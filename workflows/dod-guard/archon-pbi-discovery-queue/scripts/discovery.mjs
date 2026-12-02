// pbi-discovery-queue's script nodes. collect gathers the undecided records
// from the discoveries comments pbi queue runs left on their roots. apply
// carries out what the deciding session wrote: it checks every decision
// first, then files, tracks or drops each record, and writes each decision
// back into the comment its record came from. report reads what the run did
// from files, so it also reports a run whose nodes failed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  discoveriesOf,
  editComment,
  LABEL,
  listComments,
  parseRef,
  postComment,
  readComment,
  refOf,
  renderComment,
  runProcess,
  unmarkIssue,
} from "../../archon-pbi/scripts/discoveries.mjs";
import { checkoutReady } from "../../archon-pbi/scripts/pbi.mjs";
import { busyWith, classify, liveRuns, snapshot } from "../../archon-pbi/scripts/queue.mjs";
import { discoveryGate } from "../../archon-pbi/scripts/route.mjs";
import {
  createIssue,
  ghJson,
  inBacklog,
  linkedProject,
  pbiIssue,
  readIssueItem,
} from "../../archon-shared/scripts/backlog.mjs";
import { countOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";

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
const refMarker = (ref) => `<!-- pbi-discovery ${ref} -->`;

// The repository, checked the way every pbi queue checks it, without push
// access: this queue writes only issues and comments. The linked Project is
// read here so a repository without one stops before the deciding session.
function preflightCommand({ dir }) {
  const repository = checkoutReady({ push: false });
  linkedProject(runProcess, repository);
  mkdirSync(dir, { recursive: true });
  return JSON.stringify({ repository });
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
// a record already fixed there is dropped. The run's own worktree is detached
// at that commit with its submodules moved along, which leaves the checkout
// clean.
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
  const gated = discoveryGate(classify(snapshot({ queue: "discovery", repository, dir, apply: false })), waiting);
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
  const base = detachAtBase(process.cwd());
  writeJson(queuePath(dir), { repository, base, records });
  return { state: "ready", count: records.length, reason: `${taken}, read at ${base.branch} ${base.sha}${unread}` };
}

// With --pick-only=true it says which records it would decide and changes
// nothing on GitHub. The result is also written to collected.json for report.
// --waiting-limit has no default here: the workflow input holds the one default.
function collectCommand({ repository, dir, workflow, "pick-only": pickOnly = "false", limit = "20", "waiting-limit": waitingLimit }) {
  const max = countOption(limit, "limit");
  const waiting = countOption(waitingLimit, "waiting-limit");
  mkdirSync(dir, { recursive: true });
  const chosen = choose({ repository, dir, workflow, preview: pickOnly === "true", max, waiting });
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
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

function outcomeProblems(decision, issueText) {
  const { key, outcome } = decision;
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

// Every check that needs no GitHub read: each queued ref is decided exactly
// once, keys are valid and unique, and each outcome has what it writes.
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
      problems.push(...outcomeProblems(decision, issueText));
    }
  });
  const missing = [...queued].filter((ref) => !decided.has(ref));
  if (missing.length > 0) {
    problems.push(`no decision covers ${missing.join(", ")}`);
  }
  return problems;
}

// Where the records came from: each root and the run that found it there.
function sourcesOf(refs, queue) {
  const byRef = new Map(queue.records.map((record) => [record.ref, record]));
  const seen = new Set();
  const parts = [];
  for (const ref of refs) {
    const record = byRef.get(ref);
    const label = `#${record.issue} (${record.queue ? `pbi-${record.queue}-queue ` : ""}run ${record.run})`;
    if (!seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  return parts.join(", ");
}

// A filed discovery's issue, in add-backlog-idea's layout so the refine queue
// takes it from Backlog. The markers let a pass that stopped after the create
// find the issue again instead of filing it twice.
export function issueTextOf(queue) {
  return (decision) => {
    const questions = (decision.questions ?? []).map((question) => `- ${text(question)}`);
    const found = `Found by ${sourcesOf(decision.refs, queue)}, and checked against ${queue.base.branch} at ${queue.base.sha} by pbi-discovery-queue.`;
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
      ...(questions.length > 0 ? ["", "## Open questions", "", ...questions] : []),
    ];
    return pbiIssue(lines.join("\n"));
  };
}

function trackedProblems(run, { repository, decisions }) {
  return decisions
    .filter(({ outcome }) => outcome === "track")
    .flatMap(({ key, issue }) => {
      try {
        const args = ["issue", "view", String(issue), "--repo", repository, "--json", "state"];
        const { state } = ghJson(run, args, `reading #${issue}`);
        return state === "OPEN" ? [] : [`${key} is tracked by #${issue}, which is not open`];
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
  return ghJson(run, [...args, "--json", "number,body"], "listing the issues this token filed");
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
  const number = createIssue(run, { repository, title, body, scratch, what: `filing ${decision.key}` });
  inBacklog(run, { repository, issue: number, project });
  return number;
}

// New evidence goes to the open issue once: a comment that already carries
// one of the markers is left as it is.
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
  const from = `Found by ${sourcesOf(decision.refs, queue)}; added by pbi-discovery-queue run \`${runId}\`.`;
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
// then the decisions are written back.
export function applyDecisions(run, { repository, queue, decisions, runId, scratch }) {
  const issueText = issueTextOf(queue);
  const problems = checkDecisions(queue, decisions, issueText);
  if (problems.length === 0) {
    problems.push(...trackedProblems(run, { repository, decisions }));
  }
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const written = { filed: [], tracked: [], dropped: [] };
  const verdicts = new Map();
  const needsProject = decisions.some(({ outcome }) => outcome === "file");
  const project = needsProject ? linkedProject(run, repository) : null;
  const earlier = needsProject ? filedEarlier(run, repository) : [];
  for (const decision of decisions) {
    let issue = null;
    if (decision.outcome === "file") {
      issue = fileOne(run, { repository, decision, issueText, earlier, project, scratch });
      written.filed.push({ key: decision.key, issue });
    } else if (decision.outcome === "track") {
      trackOne(run, { repository, decision, queue, runId, scratch });
      issue = decision.issue;
      written.tracked.push({ key: decision.key, issue });
    } else {
      written.dropped.push({ key: decision.key, reason: text(decision.reason) });
    }
    const verdict = { outcome: decision.outcome, issue, reason: text(decision.reason).replace(/\s+/gu, " "), run: runId, sha: queue.base.sha };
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
  const state = collected?.state ?? "failed";
  let reason = collected?.reason ?? "collect did not finish; the run's log says why";
  if (state === "ready" && applied === null) {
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
  },
});
