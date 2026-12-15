// pbi-discovery-queue's script nodes. collect gathers the undecided records
// from the discoveries comments pbi queue runs left on their roots. apply
// carries out what the deciding session wrote: it checks every decision
// first, then files, tracks or drops each record, and writes each decision
// back into the comment its record came from. report reads what the run did
// from files, so it also reports a run whose nodes failed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  discoveriesOf,
  editComment,
  LABEL,
  listComments,
  parseRef,
  postComment,
  readComment,
  refMarker,
  refOf,
  renderComment,
  runProcess,
  unmarkIssue,
} from "../../archon-pbi/scripts/discoveries.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { checkoutReady, repositoryReady } from "../../archon-pbi/scripts/pbi.mjs";
import { busyWith, classify, liveRuns, snapshot } from "../../archon-pbi/scripts/queue.mjs";
import { discoveryGate } from "../../archon-pbi/scripts/route.mjs";
import {
  createIssue,
  ghJson,
  inBacklog,
  linkedProject,
  pbiIssue,
  readIssueItem,
  replyLine,
} from "../../archon-shared/scripts/backlog.mjs";
import { countOption, flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { isBudgetShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { copyTickFolder, workerOf } from "../../archon-shared/scripts/worker.mjs";
import { startWorker } from "../../archon-pbi/scripts/work.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const queuePath = (dir) => join(dir, "queue.json");
const decisionsPath = (dir) => join(dir, "decisions.json");
const collectedPath = (dir) => join(dir, "collected.json");
const appliedPath = (dir) => join(dir, "applied.json");

const KEY = /^[a-z0-9][a-z0-9-]{2,80}$/u;
const OUTCOMES = ["file", "track", "drop"];
const TITLE_LIMIT = 200;
// What a kept record is (policy.md): `player` when a player or user of the
// repository's product would notice it, `housekeeping` when nobody would:
// CI, docs, tests, smoke checks, tooling and consistency.
const KINDS = ["player", "housekeeping"];
// The label on a repository's combined housekeeping issue. On 2026-12-01 to
// 2026-12-04 discovery filed every small finding on write-off as an issue of
// its own, and more than 25 closed with no change a player would see. The
// owner ruled that one run files at most one housekeeping issue, and that
// while it is open later runs add their records to it.
export const HOUSEKEEPING = "pbi-housekeeping";
// Where a defect in the workflow itself is filed instead of the product's
// board (owner, 2026-12-04): dod-guard's in its own repository, and the
// Archon pack's in archon-home.
export const TOOL_REPOSITORIES = Object.freeze(["TychoHenzen/dod-guard", "TychoHenzen/archon-home"]);

// The repositories a decision may write to, spelled as given here: the
// product's and the two tools'. GitHub reads a name in any case.
const targetsOf = (queue) => [queue.repository, ...TOOL_REPOSITORIES];
const targetOf = (queue, name) =>
  targetsOf(queue).find((target) => target.toLowerCase() === String(name ?? "").trim().toLowerCase()) ?? "";

// The open combined housekeeping issues in `repository`, oldest first.
export function openHousekeeping(run, repository) {
  const args = ["issue", "list", "--repo", repository, "--label", HOUSEKEEPING, "--state", "open", "--limit", "100"];
  const listed = ghJson(run, [...args, "--json", "number"], `listing ${repository}'s open ${HOUSEKEEPING} issues`);
  return listed.map(({ number }) => number).sort((a, b) => a - b);
}

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project is
// read here so a repository without one stops before the deciding session.
// `dod_guard` is the dod-guard export the pin step took for this run, which
// the deciding session reads. The tick (--in-place=true) runs in the
// repository's own checkout with no worktree, since it only reads GitHub; the
// worker run it starts proves its own worktree (archon-shared/scripts/worker.mjs).
function preflightCommand({ dir, "in-place": inPlace = "false" }) {
  const dodGuard = pinnedRoot();
  const repository = flagOption(inPlace, "--in-place") ? repositoryReady() : checkoutReady({ push: false });
  linkedProject(runProcess, repository);
  mkdirSync(dir, { recursive: true });
  return JSON.stringify({ repository, dod_guard: dodGuard });
}

// The undecided records on every labelled issue, oldest issue first. An issue
// whose records are all decided is `settled`: it kept the label only because
// an earlier pass stopped before removing it. A record comment that does not
// parse is `damaged`, and its issue keeps the label so a person sees it.
export function gather(run, { repository }) {
  const args = ["issue", "list", "--repo", repository, "--label", LABEL, "--state", "all", "--limit", "200"];
  const listed = ghJson(run, [...args, "--json", "number"], `listing the issues labelled ${LABEL}`);
  const records = [];
  const settled = [];
  const damaged = [];
  for (const issue of listed.map(({ number }) => number).sort((a, b) => a - b)) {
    const found = listComments(run, repository, issue).map(discoveriesOf).filter(Boolean);
    const broken = found.filter(({ problem }) => problem);
    damaged.push(...broken.map(({ commentId, problem }) => `#${issue} comment ${commentId}: ${problem}`));
    const waiting = found
      .filter(({ data }) => data)
      .flatMap(({ commentId, data }) =>
        data.records.flatMap(({ title, where, evidence, effect, decision }, index) =>
          decision === null
            ? [{ ref: refOf(issue, commentId, index), issue, run: data.run, queue: data.queue ?? "", title, where, evidence, effect }]
            : [],
        ),
      );
    records.push(...waiting);
    if (waiting.length === 0 && broken.length === 0) {
      settled.push(issue);
    }
  }
  return { records, settled, damaged };
}

// The deciding session reads the code as it is on the default branch now, so
// a record already fixed there is dropped. The worker run's own worktree is
// detached at that commit with its submodules moved along, which leaves the
// checkout clean. The tick leaves this to the worker: it has no worktree to
// move.
function detachAtBase(repo) {
  const view = ghJson(runProcess, ["repo", "view", "--json", "defaultBranchRef"], "reading the default branch");
  const branch = view.defaultBranchRef.name;
  git(["fetch", "-q", "origin", branch], repo);
  git(["switch", "--detach", "-q", `origin/${branch}`], repo);
  syncSubmodules(repo);
  return { branch, sha: git(["rev-parse", "HEAD"], repo) };
}

// The run takes no record while `waiting` roots or more already wait for the
// refine and build queues (route.mjs discoveryGate), a pick-only run as well.
// It reads the Project as the queues do and writes nothing there.
function choose({ repository, dir, workflow, preview, max, waiting }) {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const busy = busyWith(liveRuns(process.cwd()), workflow, self);
  if (busy.length > 0) {
    return { state: "busy", count: 0, reason: `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})` };
  }
  // A tick GitHub's API budget cannot pay for is busy too: the next one reads.
  let project;
  try {
    project = snapshot({ queue: "discovery", repository, dir, apply: false });
  } catch (error) {
    if (isBudgetShort(error)) {
      return { state: "busy", count: 0, reason: error.message };
    }
    throw error;
  }
  const gated = discoveryGate(classify(project), waiting);
  if (gated) {
    return { state: "idle", count: 0, reason: gated };
  }
  const found = gather(runProcess, { repository });
  if (!preview) {
    for (const issue of found.settled) {
      unmarkIssue(runProcess, { repository, issue });
    }
  }
  const records = found.records.slice(0, max);
  const unread = found.damaged.length > 0 ? `; unreadable: ${found.damaged.join("; ")}` : "";
  if (records.length === 0) {
    return { state: "idle", count: 0, reason: `no discovery waits for a decision${unread}` };
  }
  const taken = `${records.length} of the ${found.records.length} waiting`;
  if (preview) {
    return { state: "preview", count: records.length, reason: `would decide ${taken}: ${records.map(({ ref }) => ref).join(", ")}${unread}` };
  }
  const [housekeeping = null] = openHousekeeping(runProcess, repository);
  writeJson(queuePath(dir), { repository, base: null, housekeeping, records });
  return { state: "ready", count: records.length, reason: `${taken}${unread}` };
}

// With --pick-only=true it says which records it would decide and changes
// nothing on GitHub. The result is also written to collected.json for report.
// --waiting-limit has no default here: the workflow input holds the one default.
function collectCommand({ repository, dir, workflow, "pick-only": pickOnly = "false", limit = "20", "waiting-limit": waitingLimit }) {
  const max = countOption(limit, "limit");
  const waiting = countOption(waitingLimit, "waiting-limit");
  mkdirSync(dir, { recursive: true });
  // A connection lost while it reads ends the tick busy, and the next one waits for it (network.mjs).
  const take = () => choose({ repository, dir, workflow, preview: pickOnly === "true", max, waiting });
  const chosen = unlessOffline(take, (reason) => ({ state: "busy", count: 0, reason }));
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
}

// --- The tick and its worker (archon-shared/scripts/worker.mjs) ---

const WORK_FILE = "work.json";

// The tick's node after its collect found records: starts the worker run that
// decides them, in the repository's own checkout, and goes on once Archon has
// built that run's worktree. When Archon cannot build it, in one of the two
// ways work.mjs names, this prints outcome "gave-up" and the tick ends
// completed, with every record still waiting; any other failure fails the
// node. `--source` is the tick's own run folder, which the worker copies.
function workCommand({ workflow, dir, source }) {
  const worker = workerOf(workflow);
  if (!worker) {
    throw new Error(`${workflow} has no worker run`);
  }
  const tick = process.env.WORKFLOW_ID;
  if (!tick) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const collected = readJson(collectedPath(dir));
  if (collected.state !== "ready") {
    throw new Error(`collect found no record to decide (${collected.state}), so there is no worker to start`);
  }
  const started = startWorker({ worker, tick, inputs: [`source=${resolve(source)}`], folder: process.cwd() });
  writeJson(join(dir, WORK_FILE), started);
  const reason = started.reason ?? `worker run ${started.run} decides them in a worktree of its own`;
  return JSON.stringify({ outcome: started.outcome, run: started.run, reason });
}

// The worker run's first node: copies the tick's run folder, which holds
// collected.json, queue.json and the dod-guard pin, so the worker goes on
// from the tick's collect. The copy leaves out the tick's github-reads.jsonl,
// which the daily review counts under the tick (copyTickFolder). Prints the
// collect's result.
function adoptCommand({ source, dir }) {
  const from = resolve(source);
  const own = resolve(dir);
  if (from === own) {
    throw new Error("--source is this run's own folder; it must be the tick's");
  }
  const chosen = join(from, "discovery", "collected.json");
  if (!existsSync(chosen)) {
    throw new Error(`${from} holds no discovery/collected.json: the tick that started this run collected nothing`);
  }
  const collected = readJson(chosen);
  if (collected.state !== "ready") {
    throw new Error(`the tick that started this run found no record to decide (${collected.state}: ${collected.reason})`);
  }
  copyTickFolder(from, own);
  return JSON.stringify(collected);
}

// The worker's first work: moves its worktree to the default branch (the
// tick could not) and records the commit in queue.json, which the deciding
// session reads, and in the collect's reason, which the report shows.
function baseCommand({ dir }) {
  const queue = readJson(queuePath(dir));
  const base = detachAtBase(process.cwd());
  writeJson(queuePath(dir), { ...queue, base });
  const collected = readJson(collectedPath(dir));
  const [taken, ...unread] = String(collected.reason).split("; unreadable: ");
  const unreadable = unread.length > 0 ? `; unreadable: ${unread.join("; unreadable: ")}` : "";
  writeJson(collectedPath(dir), { ...collected, reason: `${taken}, read at ${base.branch} ${base.sha}${unreadable}` });
  return JSON.stringify(base);
}

const text = (value) => (typeof value === "string" ? value.trim() : "");

function shapeProblems(decision, at) {
  const problems = [];
  const name = typeof decision?.key === "string" ? decision.key : `decision ${at + 1}`;
  if (!KEY.test(String(decision?.key))) {
    problems.push(`${name}: key must be 3 to 81 lowercase letters, digits and hyphens`);
  }
  if (!OUTCOMES.includes(decision?.outcome)) {
    problems.push(`${name}: outcome must be one of ${OUTCOMES.join(", ")}`);
  }
  if (text(decision?.reason) === "") {
    problems.push(`${name}: reason is empty`);
  }
  if (!Array.isArray(decision?.refs) || decision.refs.length === 0) {
    problems.push(`${name}: refs is empty`);
  }
  return problems;
}

// A kept record names what it is and where it goes. Whether a defect is the
// workflow's own is the deciding session's call (policy.md), so the script
// checks only that the repository is one of the three.
function keptProblems(decision, queue) {
  const { key } = decision;
  const problems = [];
  if (!KINDS.includes(decision.kind)) {
    problems.push(`${key}: kind must be one of ${KINDS.join(", ")}`);
  }
  if (targetOf(queue, decision.repository) === "") {
    problems.push(`${key}: repository must be one of ${targetsOf(queue).join(", ")}, not "${text(decision.repository)}"`);
  }
  return problems;
}

function outcomeProblems(decision, queue, issueText) {
  const { key, outcome } = decision;
  if (outcome !== "drop") {
    const kept = keptProblems(decision, queue);
    if (kept.length > 0) {
      return kept;
    }
  }
  if (outcome === "file") {
    const title = text(decision.title);
    if (title === "" || title.includes("\n") || title.length > TITLE_LIMIT) {
      return [`${key}: a filed discovery needs a one-line title under ${TITLE_LIMIT} characters`];
    }
    if (text(decision.idea) === "" || text(decision.context) === "") {
      return [`${key}: a filed discovery needs its idea and context`];
    }
    if (!Array.isArray(decision.questions) || decision.questions.some((question) => text(question) === "")) {
      return [`${key}: questions must be a list of non-empty lines`];
    }
    const { problem } = issueText(decision);
    return problem ? [`${key}: ${problem}`] : [];
  }
  if (outcome === "track" && !(Number.isInteger(decision.issue) && decision.issue > 0)) {
    return [`${key}: a tracked discovery needs the open issue's number`];
  }
  return [];
}

// One run files at most one housekeeping issue in each repository, with every
// housekeeping record it keeps there. ASSUMPTION: the owner's "one per run"
// counts per repository, because an issue cannot span two, and a tool's
// housekeeping never goes on the product's board.
function housekeepingFilings(queue, decisions) {
  const byTarget = new Map();
  for (const decision of decisions) {
    if (decision?.outcome === "file" && decision.kind === "housekeeping" && targetOf(queue, decision.repository)) {
      const target = targetOf(queue, decision.repository);
      byTarget.set(target, [...(byTarget.get(target) ?? []), decision.key]);
    }
  }
  return [...byTarget]
    .filter(([, keys]) => keys.length > 1)
    .map(([target, keys]) => `${keys.join(", ")} each file a housekeeping issue in ${target}; file one there that names every item`);
}

// Every check that needs no GitHub read: each queued ref is decided exactly
// once, keys are valid and unique, each outcome has what it writes, and a run
// files at most one housekeeping issue in a repository.
export function checkDecisions(queue, decisions, issueText) {
  if (!Array.isArray(decisions)) {
    return ["decisions.json has no decisions list"];
  }
  const queued = new Set(queue.records.map(({ ref }) => ref));
  const seenKeys = new Set();
  const decided = new Map();
  const problems = [];
  decisions.forEach((decision, at) => {
    const shape = shapeProblems(decision, at);
    problems.push(...shape);
    if (seenKeys.has(decision?.key)) {
      problems.push(`${decision.key}: the key is used twice`);
    }
    seenKeys.add(decision?.key);
    for (const ref of Array.isArray(decision?.refs) ? decision.refs : []) {
      if (!queued.has(ref)) {
        problems.push(`${decision.key}: ${ref} is not in the queue`);
      } else if (decided.has(ref)) {
        problems.push(`${ref} is decided by both ${decided.get(ref)} and ${decision.key}`);
      }
      decided.set(ref, decision?.key);
    }
    if (shape.length === 0) {
      problems.push(...outcomeProblems(decision, queue, issueText));
    }
  });
  const missing = [...queued].filter((ref) => !decided.has(ref));
  if (missing.length > 0) {
    problems.push(`no decision covers ${missing.join(", ")}`);
  }
  problems.push(...housekeepingFilings(queue, decisions));
  return problems;
}

// Where the records came from: each root and the run that found it there. In
// an issue filed in another repository a bare #12 would name that
// repository's issue, so the root is named with its own repository there.
function sourcesOf(refs, queue, target) {
  const byRef = new Map(queue.records.map((record) => [record.ref, record]));
  const home = target && target !== queue.repository ? queue.repository : "";
  const seen = new Set();
  const parts = [];
  for (const ref of refs) {
    const record = byRef.get(ref);
    const label = `${home}#${record.issue} (${record.queue ? `pbi-${record.queue}-queue ` : ""}run ${record.run})`;
    if (!seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  return parts.join(", ");
}

// A filed discovery's issue, in add-backlog-idea's layout so the refine queue
// takes it from Backlog. The markers let a pass that stopped after the create
// find the issue again instead of filing it twice, and the build queue reads
// them to take the issue after the owner's own (route.mjs). A combined
// housekeeping issue says that later runs add to it.
export function issueTextOf(queue) {
  return (decision) => {
    const target = targetOf(queue, decision.repository) || queue.repository;
    const questions = (decision.questions ?? []).map((question) => `- ${text(question)}`);
    const at = target === queue.repository ? queue.base.branch : `${queue.repository}'s ${queue.base.branch}`;
    const found = `Found by ${sourcesOf(decision.refs, queue, target)}, and checked against ${at} at ${queue.base.sha} by pbi-discovery-queue.`;
    const combined =
      decision.kind === "housekeeping"
        ? [
            "",
            "This is the combined housekeeping issue: nothing in it changes what a player or user sees. " +
              "While it is open, pbi-discovery-queue adds each new housekeeping record to it as a comment instead of filing another issue.",
          ]
        : [];
    const lines = [
      `# ${text(decision.title)}`,
      ...decision.refs.map(refMarker),
      "## Idea",
      "",
      text(decision.idea),
      "",
      "## Context",
      "",
      text(decision.context),
      "",
      found,
      ...combined,
      ...(questions.length > 0 ? ["", "## Open questions", "", ...questions] : []),
    ];
    return pbiIssue(lines.join("\n"));
  };
}

// An issue as the discoveries comment and the errors name it: bare in the
// product's repository, with its repository anywhere else.
const issueIn = (queue, target, issue) => (target === queue.repository ? `#${issue}` : `${target}#${issue}`);

function trackedProblems(run, { queue, decisions }) {
  return decisions
    .filter(({ outcome }) => outcome === "track")
    .flatMap(({ key, issue, repository }) => {
      const target = targetOf(queue, repository);
      try {
        const args = ["issue", "view", String(issue), "--repo", target, "--json", "state"];
        const { state } = ghJson(run, args, `reading ${issueIn(queue, target, issue)}`);
        return state === "OPEN" ? [] : [`${key} is tracked by ${issueIn(queue, target, issue)}, which is not open`];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}

// While a repository's combined housekeeping issue is open, a run adds its
// housekeeping records there (trackOne), so a filing would be a second one.
// checkDecisions has already allowed at most one such filing per repository.
function housekeepingProblems(run, { queue, decisions }) {
  return decisions
    .filter(({ outcome, kind }) => outcome === "file" && kind === "housekeeping")
    .flatMap(({ key, repository }) => {
      const target = targetOf(queue, repository);
      try {
        const [open] = openHousekeeping(run, target);
        return open === undefined
          ? []
          : [`${key} files a housekeeping issue while ${issueIn(queue, target, open)} is open as the combined one: track its records there with a comment that names each item`];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}

// Issues this token filed, read once per pass for the markers a filing that
// stopped half way left behind. ASSUMPTION: that filing is among the token's
// 200 newest issues, because it happened in the pass just before this one.
function filedEarlier(run, repository) {
  const args = ["issue", "list", "--repo", repository, "--author", "@me", "--state", "all", "--limit", "200"];
  return ghJson(run, [...args, "--json", "number,body"], `listing the issues this token filed in ${repository}`);
}

// `gh issue create --label` fails on a label the repository lacks.
function housekeepingLabel(run, repository) {
  const description = "The one issue pbi-discovery-queue adds housekeeping records to";
  const args = ["label", "create", HOUSEKEEPING, "--repo", repository, "--force", "--color", "C5DEF5", "--description", description];
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`creating the ${HOUSEKEEPING} label in ${repository} failed: ${replyLine(reply)}`);
  }
}

function fileOne(run, { repository, decision, issueText, earlier, project, scratch }) {
  const markers = decision.refs.map(refMarker);
  const found = earlier.find(({ body }) => markers.some((marker) => String(body).includes(marker)));
  if (found) {
    if (readIssueItem(run, { repository, issue: found.number, project }).item === null) {
      inBacklog(run, { repository, issue: found.number, project });
    }
    return found.number;
  }
  const { title, body } = issueText(decision);
  const labels = decision.kind === "housekeeping" ? [HOUSEKEEPING] : [];
  if (labels.length > 0) {
    housekeepingLabel(run, repository);
  }
  const number = createIssue(run, { repository, title, body, labels, scratch, what: `filing ${decision.key}` });
  inBacklog(run, { repository, issue: number, project });
  return number;
}

// New evidence goes to the open issue once: a comment that already carries
// one of the markers is left as it is. This is also how a record joins an open
// combined housekeeping issue, whatever its Status. ASSUMPTION: past Backlog
// that issue's spec is settled and refinement does not read it again, so a
// record added then reaches whoever builds or reviews it through the comment
// alone. The owner chose adding to the open issue over filing a second one.
function trackOne(run, { repository, decision, queue, runId, scratch }) {
  const comment = text(decision.comment);
  if (comment === "") {
    return;
  }
  const markers = decision.refs.map(refMarker);
  const posted = listComments(run, repository, decision.issue).some(({ body }) =>
    markers.some((marker) => String(body).includes(marker)),
  );
  if (posted) {
    return;
  }
  const from = `Found by ${sourcesOf(decision.refs, queue, repository)}; added by pbi-discovery-queue run \`${runId}\`.`;
  postComment(run, { repository, issue: decision.issue, body: [...markers, comment, "", from].join("\n"), scratch });
}

// Each decision goes into the comment its record came from, read again first
// so a decision an earlier attempt wrote stays. An issue left with no waiting
// record loses the label.
function writeBack(run, { repository, verdicts, scratch }) {
  const comments = new Map();
  for (const ref of verdicts.keys()) {
    const { issue, commentId } = parseRef(ref);
    comments.set(commentId, issue);
  }
  for (const [commentId, issue] of comments) {
    const found = discoveriesOf(readComment(run, repository, commentId));
    if (!found?.data) {
      throw new Error(`comment ${commentId} on #${issue} is no longer a discoveries record`);
    }
    const records = found.data.records.map((record, index) => ({
      ...record,
      decision: verdicts.get(refOf(issue, commentId, index)) ?? record.decision,
    }));
    editComment(run, { repository, commentId, body: renderComment({ ...found.data, records }), scratch });
  }
  for (const issue of new Set(comments.values())) {
    const found = listComments(run, repository, issue).map(discoveriesOf).filter(Boolean);
    const waiting = found.some(({ data }) => data === null || data.records.some(({ decision }) => decision === null));
    if (!waiting) {
      unmarkIssue(run, { repository, issue });
    }
  }
}

// Every check runs before the first write, then the issue and comment writes,
// then the decisions are written back. Each repository a filing goes to has
// its Project and earlier filings read before the first write too, so one
// with no linked Project stops the pass with nothing written. A decision
// written to another repository names it in its verdict.
export function applyDecisions(run, { repository, queue, decisions, runId, scratch }) {
  const issueText = issueTextOf(queue);
  const problems = checkDecisions(queue, decisions, issueText);
  if (problems.length === 0) {
    problems.push(...trackedProblems(run, { queue, decisions }), ...housekeepingProblems(run, { queue, decisions }));
  }
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const written = { filed: [], tracked: [], dropped: [] };
  const verdicts = new Map();
  const filedIn = [...new Set(decisions.filter(({ outcome }) => outcome === "file").map((decision) => targetOf(queue, decision.repository)))];
  const projects = new Map(filedIn.map((target) => [target, linkedProject(run, target)]));
  const earlier = new Map(filedIn.map((target) => [target, filedEarlier(run, target)]));
  for (const decision of decisions) {
    const target = targetOf(queue, decision.repository);
    let issue = null;
    if (decision.outcome === "file") {
      issue = fileOne(run, { repository: target, decision, issueText, earlier: earlier.get(target), project: projects.get(target), scratch });
    } else if (decision.outcome === "track") {
      trackOne(run, { repository: target, decision, queue, runId, scratch });
      issue = decision.issue;
    }
    const elsewhere = issue !== null && target !== queue.repository ? { repository: target } : {};
    if (decision.outcome === "drop") {
      written.dropped.push({ key: decision.key, reason: text(decision.reason) });
    } else {
      written[decision.outcome === "file" ? "filed" : "tracked"].push({ key: decision.key, issue, ...elsewhere });
    }
    const reason = text(decision.reason).replace(/\s+/gu, " ");
    const verdict = { outcome: decision.outcome, issue, ...elsewhere, reason, run: runId, sha: queue.base.sha };
    for (const ref of decision.refs) {
      verdicts.set(ref, verdict);
    }
  }
  writeBack(run, { repository, verdicts, scratch });
  return written;
}

function applyCommand({ repository, dir }) {
  if (!existsSync(decisionsPath(dir))) {
    throw new Error("the deciding session wrote no decisions.json");
  }
  const queue = readJson(queuePath(dir));
  const { decisions, summary } = readJson(decisionsPath(dir));
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  const written = applyDecisions(runProcess, { repository, queue, decisions, runId, scratch: dir });
  const applied = { ...written, summary: text(summary) };
  writeJson(appliedPath(dir), applied);
  return JSON.stringify(applied);
}

// What the run did, from the files collect and apply wrote: a failed node
// leaves no output a later node may read, but its files stay.
function reportCommand({ dir }) {
  const collected = existsSync(collectedPath(dir)) ? readJson(collectedPath(dir)) : null;
  const applied = existsSync(appliedPath(dir)) ? readJson(appliedPath(dir)) : null;
  const worked = existsSync(join(dir, WORK_FILE)) ? readJson(join(dir, WORK_FILE)) : null;
  // A tick that gave up for its worktree is busy, as a tick short of API
  // budget or memory is, so daily-review counts it as a tick given up and not
  // as a failure; every record waits for the next tick.
  if (worked?.outcome === "gave-up") {
    return JSON.stringify({ state: "busy", reason: worked.reason, filed: [], tracked: [], dropped: [], summary: "" }, null, 2);
  }
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (worked?.outcome === "started") {
    reason = `${reason}; worker run ${worked.run} decides them in a worktree of its own`;
  } else if (state === "ready" && applied === null) {
    reason = `${reason}; nothing was applied, so every record still waits`;
  }
  const empty = { filed: [], tracked: [], dropped: [], summary: "" };
  return JSON.stringify({ state, reason, ...empty, ...(applied ?? {}) }, null, 2);
}

runCli({
  url: import.meta.url,
  name: "discovery.mjs",
  commands: {
    preflight: preflightCommand,
    collect: collectCommand,
    apply: applyCommand,
    report: reportCommand,
    adopt: adoptCommand,
    base: baseCommand,
    work: workCommand,
  },
});
