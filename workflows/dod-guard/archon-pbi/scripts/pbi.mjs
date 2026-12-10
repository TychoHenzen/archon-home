// The script nodes of the pbi queues and the blocks they include. Each
// command reads the files and flags its node passes, decides through
// route.mjs, step.mjs or tasks.mjs, and prints JSON for the node's
// output_format.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { countOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { isBudgetShort, unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { isNotFound, retryingReads } from "../../archon-shared/scripts/gh-read.mjs";
import { availableMb, memoryShortfall } from "../../archon-shared/scripts/memory.mjs";
import { discardSubmodules, syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import {
  askedIssues,
  askOwner,
  holdUntil,
  issueOpen,
  liveRunsIn,
  mainCheckout,
  markUsed,
  postAnswer,
  readAnswer,
} from "./ask.mjs";
import { publishDiscoveries, readComment, runProcess } from "./discoveries.mjs";
import { readHandoff } from "./handoff.mjs";
import { holdIssue } from "./hold.mjs";
import { idleAlert } from "./idle.mjs";
import { runLimitStop, waitReason } from "./limit.mjs";
import { moveIssue, takesIssues } from "./move.mjs";
import { busyWith, classify, heldElsewhere, historyOf, liveRuns, readQueue, snapshot } from "./queue.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { REROUTE_FILE, RESOLVED_FILE, pendingReroute, reroutesLeft, resolution, resolvedOf } from "./resolve.mjs";
import {
  builtSpec,
  capped,
  mergeGate,
  misfit,
  oneLine,
  ownersOf,
  pickRoot,
  refineGate,
  routeRoot,
  secondReview,
  settle,
  specBuild,
  stageName,
} from "./route.mjs";
import { nextQuestion, questionsShown, recordAnswers, specGate } from "./questions.mjs";
import { flowOf, isSpecQuestion } from "./spec.mjs";
import { stepOf } from "./step.mjs";
import { commitPlan, commitSubject, newState, nextTask, planOf, recordAttempt } from "./tasks.mjs";

const { parseStepPlans } = await importDodGuard("lib", "step-plan-parse.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const statePath = (dir) => join(dir, "state.json");
// settle's record of a step, which act reads (settleCommand, actCommand).
const SETTLED_FILE = "settled.json";
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

// review-pr scans with quality-guard, so a missing or disabled one would stop
// the first review after every earlier stage had already spent.
export function guardProblem(plugins) {
  const guard = plugins.find((plugin) => String(plugin.id).startsWith("quality-guard@"));
  if (!guard) {
    return "claude plugin list shows no quality-guard@ entry; review-pr cannot scan";
  }
  return guard.enabled ? "" : `quality-guard is disabled; run: claude plugin enable ${guard.id}`;
}

const firstLineOf = (result) =>
  result.stderr?.trim().split("\n")[0] || result.error?.message || `exit ${result.status}`;
const remotesOf = (repo) => run("git", ["remote"], repo).split("\n").filter(Boolean);

// gh names the repository from the checkout's remotes. With no remote there is
// nowhere to deliver to; with one that gh cannot read, the GitHub token the run
// uses lacks access, and Archon hands its runs the GH_TOKEN from its .env.
export function repositoryProblem({ repo, remotes, said }) {
  if (remotes.length === 0) {
    return (
      `${repo} has no git remote, so it is not a checkout of a GitHub repository; ` +
      "start the run from a checkout of the repository the work belongs to"
    );
  }
  return (
    `gh cannot read the repository behind ${repo}'s remote (gh repo view: ${said}); ` +
    "the GitHub token this run uses, GH_TOKEN when it is set, needs access to that repository"
  );
}

function repositoryOf(repo) {
  const args = ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"];
  const view = retryingReads(spawnSync)("gh", args, { cwd: repo, encoding: "utf8" });
  if (view.status === 0) {
    return view.stdout.trim();
  }
  throw new Error(repositoryProblem({ repo, remotes: remotesOf(repo), said: firstLineOf(view) }));
}

// The lines by which a remote refuses the token: HTTP 401 or 403, or GitHub's
// own words for a refusal.
const REFUSALS = [
  /\bHTTP(?:\/[\d.]+)?\s+40[13]\b/u,
  /returned error:\s*40[13]\b/u,
  /Permission to \S.* denied/u,
  /Authentication failed/iu,
];

// Why a failed trial push failed, in git's own words. git prints its warnings
// first, such as the one for an unreadable ~/.gitconfig, so the quote is its
// first line that is not a warning. Only a refusal by the remote blames the
// token. Any other failure still stops the run, because the run's later pushes
// would fail the same way.
export function pushFailure(remote, probe) {
  const lines = String(probe.stderr ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const said = lines.find((line) => !line.startsWith("warning:")) ?? lines[0] ?? probe.error?.message;
  const failed = `cannot push to ${remote} (git push --dry-run: ${said ?? `exit ${probe.status}`})`;
  if (lines.some((line) => REFUSALS.some((refusal) => refusal.test(line)))) {
    return `the GitHub token this run uses ${failed}; give that token write access to the repository's contents`;
  }
  return (
    `this run ${failed}; git's output shows no refusal of the token, ` +
    "so the failure came from git on this machine or the network, not from the token's access"
  );
}

// A token that can read but not push lets a run interview, file and implement,
// and then fail at its first push. A dry-run push asks the remote for write
// access and changes nothing there. `env` is the tests' seam.
export function pushProblem(repo, { env = process.env } = {}) {
  const remotes = remotesOf(repo);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const probe = spawnSync("git", ["push", "--dry-run", "--quiet", remote, "HEAD:refs/heads/archon-preflight-probe"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
  });
  return probe.status === 0 ? "" : pushFailure(remote, probe);
}

// A step switches branches and keeps whatever it leaves uncommitted, so a run
// in the person's own checkout would move it off their branch or take their
// edits for its own. Only a linked worktree, such as the one
// `archon workflow run --branch` makes, has a git dir apart from the common one.
export function inPlaceProblem({ repo, gitDir, commonDir }) {
  if (resolve(gitDir) !== resolve(commonDir)) {
    return "";
  }
  return (
    `this run works in ${repo} itself, where its steps switch branches and keep what they leave; ` +
    "start it with --branch <name> so it runs in a worktree of its own"
  );
}

// goal-sdlc "Tool availability", for every queue: a GitHub repository the
// run's token can read, a worktree of the run's own, and a clean checkout,
// because settle reads every path a step leaves as that step's. Returns the
// repository's owner/name.
export function checkoutReady() {
  const repo = process.cwd();
  const repository = repositoryOf(repo);
  const blocked = inPlaceProblem({
    repo,
    gitDir: run("git", ["rev-parse", "--absolute-git-dir"], repo),
    commonDir: run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], repo),
  });
  if (blocked) {
    throw new Error(blocked);
  }
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    throw new Error(`checkout is not clean; a step would take these paths for its own: ${dirty.join(", ")}`);
  }
  return repository;
}

// Every tick runs this, and most ticks pick nothing, so it holds only the
// local checks and the one read that names the repository. What only a run
// that holds a root needs is proved once pick has picked one (provePicked).
// `dir` is the run's $ARTIFACTS_DIR.
export function preflight({ dir, queue }) {
  ownersOf(queue);
  const repository = checkoutReady();
  mkdirSync(join(dir, "pbi"), { recursive: true });
  return { repository };
}

const pluginListing = (repo) => run("claude", ["plugin", "list", "--json"], repo);

// The build and merge queues push and review, so a run of theirs that holds
// a root proves push access and saves the plugin list review-prep reads, at
// `registry`, before its first step. The push probe is a network call and
// the listing starts the Claude CLI, so a tick that picked nothing runs
// neither, and neither does a pick-only run, which runs no step. The refine
// queue edits only issues. `probe` and `listing` are the tests' seams.
export function provePicked({ state }, { queue, registry }, { probe = pushProblem, listing = pluginListing } = {}) {
  if (state !== "picked" || queue === "refine") {
    return;
  }
  if (!registry) {
    throw new Error(`the ${queue} queue's pick needs --registry, the file the plugin list is saved to`);
  }
  const repo = process.cwd();
  const refused = probe(repo);
  if (refused) {
    throw new Error(refused);
  }
  const listed = listing(repo);
  writeFileSync(registry, `${listed}\n`);
  const problem = guardProblem(JSON.parse(listed));
  if (problem) {
    throw new Error(problem);
  }
}

function issueOf(issue) {
  const number = Number(issue);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${issue}`);
  }
  return number;
}

// Why another live run of `workflow` keeps this one from taking work, or ""
// when none does. WORKFLOW_ID is this run's id, which Archon gives every node.
function busyReason(workflow) {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const busy = busyWith(liveRuns(process.cwd()), workflow, self);
  return busy.length === 0 ? "" : `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
}

// What pick reports from the queue it read. While `todoLimit` Todo roots or
// more are ready for the build queue (route.mjs refineGate), the refine queue
// refines only what a root in flight waits for, and otherwise goes idle; a
// pick-only run says so too rather than name a root. The build queue starts
// no Todo root while `mergeLimit` roots or more wait for the merge queue
// (route.mjs mergeGate), but still resumes its other work. The merge queue
// has no gate. `held` is heldElsewhere's map, and `earlier` the roots this
// run already took, which it does not take again.
export function pickFrom(queue, { classified, verdicts, held, preview, todoLimit = null, mergeLimit = null, earlier = [] }) {
  const gates = {
    refine: () => refineGate(classified, todoLimit),
    build: () => mergeGate(classified, verdicts, mergeLimit),
  };
  const wait = gates[queue]?.() ?? "";
  const picked = pickRoot(queue, classified, verdicts, held, wait, new Set(earlier));
  const taken = preview ? "preview" : "picked";
  return { state: picked.issue === null ? "idle" : taken, ...picked };
}

// Each pick takes one root. It goes idle when another run of the same
// queue is live, or when pickFrom takes none; `workflow` is the queue's
// workflow name and WORKFLOW_ID this run's id, which Archon gives every node.
// With --pick-only=true it says which root it would take and changes nothing
// on GitHub, so the merge queue does not apply the closure plan either.
// `earlier` lists the roots this run already took (rootsTaken). A machine
// with too little memory available (`memoryMb`, memory.mjs) is busy as well,
// before any read starts: the next tick picks.
function choose({ queue, workflow, repository, dir, pickOnly, todoLimit, mergeLimit, flow, earlier, memoryMb }) {
  const busy = busyReason(workflow) || memoryShortfall(memoryMb);
  if (busy) {
    return { state: "busy", issue: null, reason: busy };
  }
  const preview = pickOnly === "true";
  // A tick GitHub's API budget cannot pay for is busy too: the next one picks.
  return unlessShort(
    () => {
      const { classified, verdicts } = readQueue({ queue, repository, dir, apply: !preview, flow });
      return pickFrom(queue, { classified, verdicts, held: heldElsewhere(process.cwd()), preview, todoLimit, mergeLimit, earlier });
    },
    (reason) => ({ state: "busy", issue: null, reason }),
  );
}

// The roots this run already took, oldest first, from the roots.json its
// closes wrote. A run's first pick finds none.
const tookRoot = ({ state }) => state === "picked";

export function rootsTaken(dir) {
  const file = join(dir, ROOTS_FILE);
  return existsSync(file) ? readJson(file).filter(tookRoot).map(({ issue }) => issue) : [];
}

// A run starts each root after its first as a new run would: from a clean
// checkout at the default branch as origin has it now. close left the
// worktree detached at the last root's tip, and the run's copy of the
// default branch is as old as the run, so a step that reads the checkout
// before it switches branches would read the last root's work as the base.
// A dirty checkout fails the pick, as preflight fails a run's first. Returns
// the default branch's name.
export function freshBase(repo) {
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    throw new Error(`checkout is not clean after the run's last root; a step would take these paths for its own: ${dirty.join(", ")}`);
  }
  const advertised = run("git", ["ls-remote", "--symref", "origin", "HEAD"], repo);
  const branch = /^ref: refs\/heads\/(\S+)\s+HEAD$/mu.exec(advertised)?.[1];
  if (!branch) {
    throw new Error(`origin names no default branch: git ls-remote --symref origin HEAD printed ${oneLine(advertised)}`);
  }
  run("git", ["fetch", "-q", "origin", branch], repo);
  run("git", ["switch", "-q", "--detach", `origin/${branch}`], repo);
  syncSubmodules(repo);
  return branch;
}

// The choice is also written to pick.json for close, which runs even when
// this node fails and so cannot read its output. pick.json and route.json
// describe the root the run holds now, so a run that takes another root
// clears the last root's first: close must not read them as the new one's.
// --todo-limit belongs to the refine queue alone and --merge-limit to the
// build queue alone, and each must pass its own: the workflow input holds the
// one default.
// --flow is the queue's `flow` input: "spec" reads spec bodies as spec.mjs says.
// A picked root whose run cannot push or review (provePicked) fails the node
// before pick.json is written, so close reports a run that chose no root and
// holds nothing, as it did when preflight made those checks.
// A pick after the run's first root starts from a fresh base (freshBase) and
// passes over every root the run already took: the run's step history counts
// "in this run" (a second plan stop, a rebuilt handoff, the step limit), so a
// root that left the queue and came back would read as stopping twice. That
// root waits for the next run instead. pick.json keeps `earlier` and the
// pick's time `at` for idle.mjs, which must not count work held back from
// before the run's last pick. memory.json holds the memory available when
// the pick started. It is written first, so the folder of a pick that then
// timed out still says how short the machine was.
function pickCommand(options) {
  const { queue, workflow, repository, dir, registry, "pick-only": pickOnly = "false", flow = "plan" } = options;
  ownersOf(queue);
  const limit = (name, owner) => {
    if (queue !== owner) {
      if (options[name] !== undefined) {
        throw new Error(`--${name} is the ${owner} queue's alone, not the ${queue} queue's`);
      }
      return null;
    }
    return countOption(options[name], name);
  };
  const todoLimit = limit("todo-limit", "refine");
  const mergeLimit = limit("merge-limit", "build");
  rmSync(join(dir, "pick.json"), { force: true });
  rmSync(join(dir, "route.json"), { force: true });
  const at = new Date().toISOString();
  const memoryMb = availableMb();
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "memory.json"), { at, availableMb: memoryMb });
  const earlier = rootsTaken(dir);
  if (earlier.length > 0) {
    freshBase(process.cwd());
  }
  const picked = choose({ queue, workflow, repository, dir, pickOnly, todoLimit, mergeLimit, flow: flowOf(flow), earlier, memoryMb });
  provePicked(picked, { queue, registry });
  writeJson(join(dir, "pick.json"), { queue, repository, ...picked, at, earlier });
  if (pickOnly !== "true") {
    warnIdle({ queue, workflow, repository, picked: { ...picked, earlier }, cwd: process.cwd() });
  }
  // `waiting` is for idle.mjs, which reads it from pick.json.
  const { waiting: _waiting, ...shown } = picked;
  return JSON.stringify(shown);
}

// Tells the owner when the queue has held ready work back for hours
// (idle.mjs). The alert is beside the pick, never part of it: a tick whose
// alert could not start still reports its pick, and the next tick tries again.
function warnIdle(tick) {
  try {
    const message = idleAlert(tick);
    if (message) {
      process.stderr.write(`pick started pbi-queue-alert: ${message}\n`);
    }
  } catch (error) {
    process.stderr.write(`pick could not start pbi-queue-alert: ${String(error?.message ?? error).trim()}\n`);
  }
}

// The snapshot reask sweeps: the one pick saved seconds earlier at `picked`
// (queue.mjs takeSnapshot's annotated.json), so an idle tick takes one
// snapshot, not two. The build queue's pick writes nothing on GitHub, so its
// snapshot is as true for the sweep as one taken now. Pick saves none when
// the budget was short or it failed before its read ended, and then reask
// takes its own under `dir`. `take` is the tests' seam.
// ASSUMPTION: a file that does not parse is one a step's route is writing
// again at that moment, since the steps start beside reask and save their
// snapshots to the same path, so it counts as missing.
export function sweepSnapshot({ picked, repository, dir }, { take = snapshot } = {}) {
  if (picked && existsSync(picked)) {
    try {
      return readJson(picked);
    } catch (error) {
      process.stderr.write(`reask takes its own snapshot: ${picked} does not read (${error.message.trim()})\n`);
    }
  }
  mkdirSync(dir, { recursive: true });
  return take({ queue: "build", repository, dir, apply: false });
}

// The build queue's sweep of parks whose question reaches nobody (reask.mjs).
// It runs after pick and reads pick's snapshot (sweepSnapshot), and leaves
// the sweep to a live run of the queue, as pick leaves it the root. Nothing
// goes wrong for the run when the sweep does: the problem is in its report,
// and the next run sweeps again.
function reaskCommand({ workflow, repository, dir, picked, "pick-only": pickOnly = "false" }) {
  const deadline = Date.now() + BUDGET_MS;
  const report = { asked: [], unparked: [], released: [], retried: [], stuck: [], waiting: [], problems: [], later: [], skipped: "" };
  try {
    report.skipped = pickOnly === "true" ? "a pick-only run writes nothing" : busyReason(workflow);
    if (report.skipped) {
      return JSON.stringify(report);
    }
    const taken = sweepSnapshot({ picked, repository, dir });
    const cwd = process.cwd();
    const asking = askedIssues(liveRunsIn(mainCheckout(cwd)), repository);
    const plan = reaskPlan({ groups: classify(taken).groups, issues: taken.issues, asking });
    return JSON.stringify({ ...report, ...sweep({ plan, repository, cwd, deadline }) });
  } catch (error) {
    if (isBudgetShort(error)) {
      report.skipped = error.message;
    } else {
      report.problems.push(`the sweep stopped: ${error.message.trim()}`);
    }
    return JSON.stringify(report);
  }
}

// The routes that run a stage on the root. Only they carry the owner's
// pending answer, so a route that stops leaves it for the queue that takes
// the root next.
const STAGE_ACTIONS = new Set(["refine", "next-ticket", "assess"]);

// What routeRoot calls to read the root's handoff verdict. A read that fails
// leaves the route as it was and goes to the run's log.
function handoffReader(repository, issue, { branches }) {
  return () => {
    const { verdict, problem } = readHandoff({ repository, issue, branches });
    if (problem) {
      process.stderr.write(`${problem}\n`);
    }
    return verdict;
  };
}

// One step's route for the root the run holds. It is written beside the
// history so close can tell a run that stopped from one that did not.
// When GitHub's API budget is too low to read the Project, the route stops
// with the root still in this queue, so close leaves it unparked and the
// queue's next run carries on with it.
// The read of the owner's pending answer comes seconds after the snapshot
// read the same issue. When GitHub answers it 404, the issue was deleted or
// transferred in between, or GitHub was wrong for a moment (write-off's
// refine queue failed on one in the week before 2026-12-07). Either way this run cannot work
// the root, so the route stops with the root still in this queue, as it does
// for a low budget: close leaves it unparked and the next run reads it again.
// Any other failed read still fails the step. `queueOf` and `answerOf` are
// the tests' seams.
export function routeOf({ queue, repository, dir, issue, history, flow = "plan" }, { queueOf = readQueue, answerOf = readAnswer } = {}) {
  const number = issueOf(issue);
  const read = flowOf(flow);
  const stopped = (reason) => ({ action: "stop", issue: number, reason, at: queue });
  const queued = unlessShort(() => queueOf({ queue, repository, dir, only: number, flow: read }), stopped);
  if (queued.action === "stop") {
    return queued;
  }
  const { classified, verdicts } = queued;
  const reroutes = reroutesOf(dir);
  const pending = pendingReroute(reroutes, number);
  const handoff = handoffReader(repository, number, classified);
  const routed = routeRoot(queue, classified, verdicts, historyOf(history), number, pending, handoff);
  let answer = null;
  try {
    answer = STAGE_ACTIONS.has(routed.action) ? answerOf(repository, number) : null;
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
    return stopped(`GitHub answered 404 for #${number}'s comments just after the snapshot read the issue (${oneLine(error.message)}), so this run leaves it and the next run reads it again`);
  }
  // A route that stops leaves the reroute unfollowed; the run ends anyway.
  if (pending && routed.action !== "stop") {
    pending.followed = true;
    writeJson(join(dir, REROUTE_FILE), reroutes);
  }
  const note = [answer?.note, routed.note].filter(Boolean).join(" ");
  const reviewed = verdicts.get(number)?.reviewed === true;
  const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
  const build = group?.build ?? "plan";
  return { ...routed, note, answer: answer?.id ?? 0, reviewed, flow: group?.flow ?? read, build, chose: routed.chose ?? "" };
}

function routeCommand(options) {
  const out = routeOf(options);
  writeJson(join(options.dir, "route.json"), out);
  return JSON.stringify(out);
}

function reroutesOf(dir) {
  const file = join(dir, REROUTE_FILE);
  return existsSync(file) ? readJson(file) : [];
}

// assess picks among every In Progress owner; the queue runs only its own.
// A pull request gets one review: `reviewed` is route's word that it has it,
// and then review-pr is refused in every queue, whatever assess read.
function fitCommand({ queue, issue, assess, reviewed, build = "plan" }) {
  const picked = JSON.parse(assess);
  if (picked.owner === "review-pr" && String(reviewed) === "true") {
    return JSON.stringify({ ...picked, owner: "blocked", ...secondReview(issueOf(issue), picked.pull_request) });
  }
  if (picked.owner === "next-ticket" && specBuild(build) && picked.pull_request > 0) {
    return JSON.stringify({ ...picked, owner: "blocked", ...builtSpec(issueOf(issue), picked.pull_request) });
  }
  if (picked.owner === "blocked" || ownersOf(queue).includes(picked.owner)) {
    return JSON.stringify(picked);
  }
  return JSON.stringify({ ...picked, owner: "blocked", ...misfit(queue, issueOf(issue), picked.owner, picked.reason) });
}

// Archon keeps a run's worktree after the run, and git lets no other worktree
// switch to a branch this one has checked out, so a delivery branch left here
// would stop the next queue's step on that root. Detaching keeps every file
// and commit where it is. Returns the branch let go, or "".
export function releaseBranch(repo) {
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith("codex/")) {
    return "";
  }
  run("git", ["switch", "--detach", "-q"], repo);
  return branch;
}

// A branch that will not let go must not cost the run its report or its
// park, so its error becomes a problem in the report instead.
function letGo(repo) {
  try {
    return { released: releaseBranch(repo), problem: "" };
  } catch (error) {
    return { released: "", problem: `the delivery branch stayed checked out here: ${error.message.trim()}` };
  }
}

// A run whose last route was not stop either used every step it had or
// failed in one; a fresh route says whether the root still waits for this
// queue. If so, the root is held quietly (holdIssue), so the next run that
// takes it starts fresh instead of picking it up mid-way, and nobody is
// asked. `left` is true only when the last route stopped with the root out
// of this queue: moved on to the next queue, complete, held, or gone from
// the Project. Then nothing of this queue's is left on it, so the run may
// take another root. A route that stopped with the root still here (`at` is
// this queue: GitHub's API budget ran low, or GitHub lost the issue for a
// moment) ends the run, since the next pick would take the same root, and a
// route.json with no `at` is one written before routes said where.
function settleRoot({ queue, repository, dir, past, number, limit, max }) {
  const last = join(dir, "route.json");
  if (existsSync(last) && readJson(last).action === "stop") {
    const { reason, at } = readJson(last);
    return { fields: { parked: false, issue: number, reason }, code: 0, left: typeof at === "string" && at !== queue };
  }
  if (limit) {
    const reason = `${waitReason(limit)}; the run's discoveries post when the resumed run closes`;
    return { fields: { parked: false, issue: number, reason }, code: 0 };
  }
  // A root this run could not read again for want of API budget is left
  // unparked, as a provider limit leaves it, for the next run to take.
  const unread = (reason) => ({ fields: { parked: false, issue: number, reason: `${reason}; the root stays unparked` }, code: 0 });
  const queued = unlessShort(() => readQueue({ queue, repository, dir, only: number }), unread);
  if (queued.fields) {
    return queued;
  }
  const { classified, verdicts } = queued;
  const fresh = routeRoot(queue, classified, verdicts, past, number, null, handoffReader(repository, number, classified));
  const decision = capped(queue, fresh, past.filter((step) => step.issue === number).length, max);
  if (!decision.park) {
    return { fields: { parked: false, issue: number, reason: fresh.reason }, code: 0 };
  }
  const held = holdIssue({ repository, issue: number, reason: `${decision.blocked} Archon's log of that run says why.` });
  const fields = { parked: held.ok, issue: number, reason: decision.blocked, problem: held.problem ?? "" };
  return { fields, code: held.ok ? 0 : 1 };
}

// The stages' discovery records go to the root as one comment, even when
// settling failed. A post that fails is a problem in the report, and the
// records stay in the run's artifacts. A run is posted once, so a run a
// provider limit paused leaves the post to the close Archon runs again on
// resume, which then carries the resumed stages' records too. Posted records
// move to discoveries-<root>, so a run that takes another root does not post
// them on that one too.
function share({ queue, repository, dir, number, limit }) {
  if (limit) {
    return { discoveries: 0, problem: "" };
  }
  const folder = join(dir, "discoveries");
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  try {
    const shared = publishDiscoveries(runProcess, { repository, issue: number, queue, runId, folder, scratch: dir });
    setAside(folder, number);
    return { discoveries: shared.discoveries, problem: "" };
  } catch (error) {
    return { discoveries: 0, problem: `the discoveries stayed in ${folder}: ${error.message.trim()}` };
  }
}

// Moves a root's posted discoveries folder out of the stages' way. A folder
// already set aside for this root, from a close Archon ran again, is kept.
export function setAside(folder, number) {
  const aside = `${folder}-${number}`;
  if (existsSync(folder) && !existsSync(aside)) {
    renameSync(folder, aside);
  }
}

// Every root a run closed, in order, for report. A close Archon runs again
// on resume replaces its root's entry.
const ROOTS_FILE = "roots.json";

function recordRoot(dir, closed) {
  const file = join(dir, ROOTS_FILE);
  const roots = existsSync(file) ? readJson(file) : [];
  const others = roots.filter((root) => root.issue !== closed.issue);
  writeJson(file, [...others, closed]);
}

// The Project snapshots that a run's steps saved under `dir` (queue.mjs
// takeSnapshot writes snapshot.json and annotated.json, about 3 MB each in
// December 2026), which only steps of the same run read. A run whose every
// pick found nothing (idle) or found another run of its queue at work (busy)
// drops them when it reports. Ticks like that fire several times an hour,
// and keeping their snapshots grew Archon's home by about 2 GB a day. A run
// that took or previewed a root, or closed none, keeps them for whoever
// later reads why it did what it did. A snapshot that cannot be removed is
// named on stderr and never fails the report.
const SNAPSHOT_FILES = new Set(["snapshot.json", "annotated.json"]);
const NOTHING_DONE = new Set(["idle", "busy"]);

function dropIdle(dir, closed) {
  if (closed.length === 0 || !closed.every(({ state }) => NOTHING_DONE.has(state))) {
    return;
  }
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && SNAPSHOT_FILES.has(entry.name)) {
      const path = join(entry.parentPath, entry.name);
      try {
        rmSync(path, { force: true });
      } catch (error) {
        process.stderr.write(`report kept ${path}: ${error.message.trim()}\n`);
      }
    }
  }
}

// After the step loop: settle the root, then let its branch go and post its
// discoveries, even when settling throws. Prints this root's steps. It reads
// what pick chose from pick.json, so it also reports a run that took no root.
// `--max-steps` is the queue's loop limit (its max_iterations). `again` is
// true when the root left this queue (settleRoot) and close finished
// cleanly: the queue's loop of roots then picks again, and the next root
// starts without waiting for the trigger's next fire.
function closeCommand({ dir, "max-steps": maxSteps }) {
  const max = Number(maxSteps);
  if (!Number.isInteger(max) || max < 1) {
    throw new Error(`close needs --max-steps, the queue's step limit, as a whole number; got ${maxSteps}`);
  }
  mkdirSync(dir, { recursive: true });
  const chosen = join(dir, "pick.json");
  const past = historyOf(join(dir, "history.json"));
  // close prints every field but the pick's state, which only roots.json
  // keeps, for report. A queue's loop of roots shows its last close at the
  // top level, where daily-review reads state idle or busy as a fire that
  // found nothing, and an idle pick after a root the run took is not one.
  const done = (fields, code = 0, released = "", left = false) => {
    const { state, ...rest } = fields;
    const steps = past.filter((step) => step.issue === fields.issue);
    const shown = { discoveries: 0, ...rest, released, again: left && code === 0, steps };
    recordRoot(dir, { state, ...shown });
    return { out: JSON.stringify(shown, null, 2), code };
  };
  if (!existsSync(chosen)) {
    return done({ state: "none", parked: false, issue: null, reason: "the run chose no root; its log says why" });
  }
  const { queue, repository, state, issue: number, reason } = readJson(chosen);
  if (state !== "picked") {
    return done({ state, parked: false, issue: number, reason: `${state}: ${reason}` });
  }
  // A log that cannot be read fails close like a settle that throws: the
  // branch still lets go, and the discoveries post as if no limit stopped it.
  let limit = null;
  let settled;
  let freed;
  let shared;
  try {
    limit = runLimitStop();
    settled = settleRoot({ queue, repository, dir, past, number, limit, max });
  } finally {
    freed = letGo(process.cwd());
    shared = share({ queue, repository, dir, number, limit });
  }
  const problem = [settled.fields.problem, freed.problem, shared.problem].filter(Boolean).join("; ");
  const fields = { state, ...settled.fields, discoveries: shared.discoveries, ...(problem ? { problem } : {}) };
  return done(fields, freed.problem || shared.problem ? 1 : settled.code, freed.released, settled.left === true);
}

// The result of a run that may take several roots: the last root it took, as
// its close reported it, or why it took none, and the issue of every root it
// took. A pick that found nothing after a root the run took does not hide
// that root.
// daily-review reads state idle or busy, the issue and a "#<n> is held"
// reason from every top-level output, so the list holds issue numbers and
// repeats no other root's reason. Each root's full close is in roots.json.
// A run that found nothing to do also drops its Project snapshots (dropIdle).
function reportCommand({ dir }) {
  const file = join(dir, ROOTS_FILE);
  const closed = existsSync(file) ? readJson(file) : [];
  dropIdle(dir, closed);
  const taken = closed.filter(({ state }) => state === "picked");
  const last = taken.at(-1) ?? closed.at(-1) ?? { state: "none", issue: null, reason: "the run took no root; its log says why" };
  const roots = taken.map(({ issue }) => issue);
  return JSON.stringify({ state: last.state, issue: last.issue, reason: last.reason, roots }, null, 2);
}

// A queue never discards dirty work. A stage that stopped with edits in the
// checkout keeps them on its own issue branch, pushed so they outlive the run.
function keepLeftovers(repo, step) {
  if (changedPaths(repo).length === 0) {
    return null;
  }
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith(`codex/${step.issue}-`)) {
    throw new Error(
      `${step.owner} left uncommitted paths on ${branch || "a detached HEAD"}, not #${step.issue}'s branch`,
    );
  }
  run("git", ["add", "-A"], repo);
  run("git", ["commit", "-q", "-m", `Keep the unfinished work on #${step.issue} after ${step.owner} stopped`], repo);
  run("git", ["push", "-q", "origin", `HEAD:refs/heads/${branch}`], repo);
  return { sha: run("git", ["rev-parse", "HEAD"], repo), branch };
}

// A step a provider limit cut off did not finish, so it stays out of the
// history, and Archon runs it again at the reset. Its leftovers are still
// kept, so the resumed stages start from a clean checkout.
//
// `decision` tells the next nodes what to do: "none" moves on, and "resolve"
// hands the stop to the resolve node, which sends it back, holds it, or asks
// the owner only for a permission, a secret or a forbidden action.
//
// The joined step comes from the file `--step` names, and the settled record
// also goes to SETTLED_FILE beside the history, where act reads it. Both
// outgrow a Windows command line (32,767 characters) once a stage stops with
// a long report.
function settleCommand({ step: stepFile, queue, history, repository, repo }) {
  const dir = dirname(history);
  rmSync(join(dir, RESOLVED_FILE), { force: true });
  rmSync(join(dir, SETTLED_FILE), { force: true });
  const joined = readJson(stepFile);
  const step = stepOf(joined);
  const kept = keepLeftovers(repo, step);
  const limit = runLimitStop();
  const print = (fields, code = 0) => {
    const out = JSON.stringify({ decision: "none", step, parked: false, ...fields });
    writeFileSync(join(dir, SETTLED_FILE), out);
    return { out, code };
  };
  if (limit) {
    const leftovers = kept ? `; its leftovers are kept as ${kept.sha} on ${kept.branch}` : "";
    return print({ waiting: `${waitReason(limit)}${leftovers}` });
  }
  const past = historyOf(history);
  const decision = settle(step, past, kept);
  writeJson(history, [...past, step]);
  const used = followed(repository, joined.pick.answer);
  if (!decision.park) {
    return print({ problem: used });
  }
  // Every stop goes to the resolver, a stage's own question included: a
  // skill written for a person asks at judgment calls the workflow must make
  // itself. The resolver is told how many reroutes this run has left for the
  // root, so with none left it holds or waits instead.
  const { blocked, unblocks_when: unblocksWhen } = decision;
  const stage = `${step.owner} (${stageName(step.owner)})`;
  // ASSUMPTION: a string, so the resolver's prompt shows "0" rather than
  // whatever Archon renders for an integer zero.
  const left = String(reroutesLeft(reroutesOf(dirname(history)), step.issue, step.owner));
  const stop = { issue: step.issue, stage, note: step.note, owners: ownersOf(queue).join(", "), reroutes_left: left };
  return print({
    decision: "resolve",
    blocked,
    unblocks_when: unblocksWhen,
    summary: step.summary,
    question: step.question,
    ...stop,
    problem: used,
  });
}

// The resolver's move, done: the root is filed where its fix belongs and
// closed here, and any hold on it comes off. A move that could not file or
// close the issue holds it quietly with why, and the next run tries again.
function moveRoot({ repository, issue, to, reason, dir }) {
  try {
    const moved = moveIssue(runProcess, { repository, issue, to, reason, scratch: dir });
    const released = parkIssue({ action: "unpark", repository, issue });
    const problems = [...moved.problems, released.ok ? "" : `the hold stayed on #${issue}: ${released.problem}`];
    return { moved: moved.filed, problem: problems.filter(Boolean).join("; ") };
  } catch (error) {
    const failed = `The move to ${to}, where its fix belongs, failed: ${oneLine(error.message)}`;
    return { moved: "", failed, problem: oneLine(error.message) };
  }
}

// pbi-step's act node: the resolver's choice, checked (resolve.mjs). A reroute
// waits for the next route; a wait holds the root, asking no one, until the
// issue it names closes; a move files the root in the repository its fix
// belongs in and closes it here; a hold parks it quietly for the next run;
// only the resolver's own ask puts a question to the owner. A resolver that
// failed left no answer file, and the root is held. The stop is the record
// settle left in SETTLED_FILE. `parks` stands in for ask.mjs's GitHub calls
// in a test; Archon's act node passes none.
export function actCommand({ queue, repository, dir, repo }, parks) {
  const stop = readJson(join(dir, SETTLED_FILE));
  const reroutes = reroutesOf(dir);
  const answer = join(dir, RESOLVED_FILE);
  const resolved = resolvedOf(existsSync(answer) ? readFileSync(answer, "utf8") : null);
  const isOpen = (ref) => issueOpen(repository, ref);
  const takes = (to) => takesIssues(runProcess, to);
  const decided = { queue, repository, issue: stop.issue, decision: stop, resolved, reroutes, isOpen, takesIssues: takes };
  const chosen = resolution(decided);
  const acted = { rerouted: false, owner: "", parked: false, asked: false, waits_on: "", moved_to: "", problem: "" };
  if (chosen.reroute) {
    writeJson(join(dir, REROUTE_FILE), [...reroutes, chosen.reroute]);
    return { out: JSON.stringify({ ...acted, rerouted: true, owner: chosen.reroute.owner }), code: 0 };
  }
  if (chosen.wait) {
    const held = holdUntil({ repository, issue: stop.issue, ...chosen.wait }, parks);
    const out = { ...acted, parked: held.ok, waits_on: chosen.wait.on, problem: held.problem ?? "" };
    return { out: JSON.stringify(out), code: held.ok ? 0 : 1 };
  }
  const moved = chosen.move ? moveRoot({ repository, issue: stop.issue, ...chosen.move, dir }) : null;
  if (moved?.moved) {
    return { out: JSON.stringify({ ...acted, moved_to: moved.moved, problem: moved.problem }), code: 0 };
  }
  const reason = moved ? moved.failed : chosen.hold?.reason;
  if (reason) {
    const held = holdIssue({ repository, issue: stop.issue, reason }, parks);
    const problem = [chosen.problem, moved?.problem ?? "", held.problem ?? ""].filter(Boolean).join("; ");
    return { out: JSON.stringify({ ...acted, parked: held.ok, problem }), code: held.ok ? 0 : 1 };
  }
  const asked = askOwner({ repository, issue: stop.issue, question: chosen.ask, cwd: repo }, parks);
  const problem = [chosen.problem, asked.problem].filter(Boolean).join("; ");
  const out = { ...acted, parked: asked.parked, asked: asked.asked, problem };
  return { out: JSON.stringify(out), code: asked.parked ? 0 : 1 };
}

// The owner's answer this step's stage read is used once the step is
// recorded, so no later step follows it again. Returns the problem, or "".
function followed(repository, id) {
  if (!id) {
    return "";
  }
  try {
    markUsed(repository, id);
    return "";
  } catch (error) {
    return `the owner's answer stays marked pending, so the next step reads it again: ${error.message.trim()}`;
  }
}

// pbi-ask's first node. The wait nodes read node outputs, and a top-level
// input reaches only the environment. A spec question (questions.mjs) saves
// the issue's questions as they read now, for the loop that asks them one at
// a time.
function questionCommand({ repository, issue, question, dir }) {
  const text = String(question ?? "").trim();
  if (!text) {
    throw new Error(`pbi-ask for #${issue} was started without a question`);
  }
  if (!isSpecQuestion(text)) {
    return JSON.stringify({ kind: "question", text, count: 0 });
  }
  return JSON.stringify(questionsShown({ repository, issue: issueOf(issue), question: text, dir }));
}

// pbi-step's gate node, after refine-spec advanced a root. It never fails:
// Archon fails the step node that reads a failed node's output, and a read
// that failed is a stop for the resolver like any other.
function gateCommand({ repository, issue, repo, dir }) {
  const number = issueOf(issue);
  try {
    return JSON.stringify(specGate({ repository, issue: number, cwd: repo, dir }));
  } catch (error) {
    const blocked = `the step that asks the owner's questions on #${number} failed: ${oneLine(error.message)}`;
    return JSON.stringify({ state: "blocked", blocked, problem: "" });
  }
}

// pbi-ask's record node: every answer on the issue in one comment, and the
// park comes off.
function recordAnswersCommand({ repository, issue, question, dir }) {
  const out = recordAnswers({ repository, issue: issueOf(issue), question, dir });
  return { out: JSON.stringify(out), code: out.unparked ? 0 : 1 };
}

// pbi-ask's last node: the answer goes on the issue, and the park comes off.
function answerCommand({ repository, issue, question, answer }) {
  const number = issueOf(issue);
  postAnswer(repository, number, question, answer);
  const released = parkIssue({ action: "unpark", repository, issue: number });
  const out = { answered: true, unparked: released.ok, problem: released.problem ?? "" };
  return { out: JSON.stringify(out), code: released.ok ? 0 : 1 };
}

function commentBody(repository, id) {
  return readComment(runProcess, repository, id).body;
}

function tasksCommand({ dir, repository, issue, branch, tasks }) {
  mkdirSync(dir, { recursive: true });
  const plans = JSON.parse(tasks).map(({ id, comment_id: commentId }) => {
    const body = commentBody(repository, commentId);
    writeFileSync(join(dir, `${id}.md`), body);
    return planOf(id, body);
  });
  const state = newState({ issue: Number(issue), branch, tasks: plans });
  writeJson(statePath(dir), state);
  return JSON.stringify({ issue: state.issue, branch, tasks: plans.map(({ id, tier }) => ({ id, tier })) });
}

function nextCommand({ dir }) {
  const next = nextTask(readJson(statePath(dir)));
  const plan = next.state === "run" ? join(dir, `${next.task}.md`) : "";
  return JSON.stringify({ model: "", agent: "", failures: "", ...next, plan });
}

// A porcelain status of R (renamed) or C (copied) carries a second path field.
const TWO_PATHS = /[RC]/u;

// Every path git reports changed, untracked files one by one, and both sides of a rename.
export function changedPaths(repo) {
  const fields = execFileSync("git", ["status", "--porcelain=v1", "-z", "-uall"], { cwd: repo, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    paths.push(fields[index].slice(3));
    if (TWO_PATHS.test(fields[index].slice(0, 2))) {
      index += 1;
      paths.push(fields[index]);
    }
  }
  return paths;
}

function commitTask({ repo, state, task, plan }) {
  const body = readFileSync(plan, "utf8");
  const verdict = commitPlan({
    branch: run("git", ["branch", "--show-current"], repo),
    expected: state.branch,
    changed: changedPaths(repo),
    planFiles: parseStepPlans(body).flatMap(({ files }) => files),
  });
  if (verdict.problem) {
    return { problem: verdict.problem, stray: verdict.stray ?? [] };
  }
  if (verdict.paths.length === 0) {
    return { problem: "", stray: [] };
  }
  const headline = commitSubject(body, { task, issue: state.issue });
  // commitPlan has checked that every changed path is the plan's, so this stages
  // only those. Naming them would fail: git refuses a path the worker already
  // moved or removed with git mv or git rm, as it is in neither the tree nor the index.
  run("git", ["add", "-A"], repo);
  run("git", ["commit", "-q", "-m", headline], repo);
  return { problem: "", stray: [] };
}

// The worker never commits (its agent file says so); this commits what it
// changed once the plan's file list accounts for every path.
function recordCommand({ dir, repo, task, model, result }) {
  const state = readJson(statePath(dir));
  const { outcome, summary } = JSON.parse(result);
  const plan = join(dir, `${task}.md`);
  const { problem, stray } = outcome === "done" ? commitTask({ repo, state, task, plan }) : { problem: "", stray: [] };
  const recorded = recordAttempt(state, { task, model, outcome, summary, problem, stray });
  writeJson(statePath(dir), recorded);
  const attempt = recorded.tasks.find(({ id }) => id === task).attempts.at(-1);
  if (attempt.outcome === "plan-defect") {
    discardAttempt(repo);
  }
  return JSON.stringify({ task, outcome: attempt.outcome, problem });
}

// A plan defect ends the task loop, and refine corrects the plan before any
// worker runs it again from the last commit. The refused attempt's
// uncommitted edits in the run's own worktree are dropped, or settle would
// keep them as unfinished work and park the root.
function discardAttempt(repo) {
  run("git", ["reset", "-q", "--hard", "HEAD"], repo);
  run("git", ["clean", "-fdq"], repo);
  discardSubmodules(repo);
}

// The task loop's until_bash: exit 0 once no task is left to run, which a
// plan defect also ends.
function leftCommand({ dir }) {
  return { out: "", code: nextTask(readJson(statePath(dir))).state === "run" ? 1 : 0 };
}

function statusCommand({ dir }) {
  const next = nextTask(readJson(statePath(dir)));
  return JSON.stringify({ state: next.state, blocked: next.blocked ?? "" });
}

runCli({
  url: import.meta.url,
  name: "pbi.mjs",
  commands: {
    preflight: (args) => JSON.stringify(preflight(args)),
    pick: pickCommand,
    reask: reaskCommand,
    route: routeCommand,
    fit: fitCommand,
    close: closeCommand,
    report: reportCommand,
    settle: settleCommand,
    act: actCommand,
    question: questionCommand,
    answer: answerCommand,
    gate: gateCommand,
    "ask-next": (args) => JSON.stringify(nextQuestion(args)),
    "ask-record": recordAnswersCommand,
    tasks: tasksCommand,
    next: nextCommand,
    record: recordCommand,
    left: leftCommand,
    status: statusCommand,
  },
});
