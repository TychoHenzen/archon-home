// The script nodes of the pbi queues and the blocks they include. Each
// command reads the files and flags its node passes, decides through
// route.mjs, step.mjs or tasks.mjs, and prints JSON for the node's
// output_format.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { countOption, flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard, pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { availableMb, headroomMb, memoryShortfall } from "../../archon-shared/scripts/memory.mjs";
import { isNetworkFailure, reachGitHub, unlessOffline, waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { discardSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { copyTickFolder, workerOf } from "../../archon-shared/scripts/worker.mjs";
import { askOwner, headed, issueOpen, issueTitle, postAnswer } from "./ask.mjs";
import { PICK_MS, unlessLate } from "./deadline.mjs";
import { publishDiscoveries, readComment, runProcess } from "./discoveries.mjs";
import { holdWithFollowUp } from "./follow-up.mjs";
import { readHandoff } from "./handoff.mjs";
import { holdIssue } from "./hold.mjs";
import { idleAlert } from "./idle.mjs";
import { keepLeftovers } from "./kept.mjs";
import { runFailedStep, runLimitStop, waitReason } from "./limit.mjs";
import { moveIssue, takesIssues } from "./move.mjs";
import { noteOf, pendingFor, readPending, settleMarks } from "./pending.mjs";
import { pickQueue } from "./pick-queue.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import {
  busyWith,
  heldElsewhere,
  historyOf,
  liveRuns,
  readQueue,
} from "./queue.mjs";
import { reaskOf } from "./reask-tick.mjs";
import { pushProblem, repositoryOf } from "./repository.mjs";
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
import { startWorker } from "./work.mjs";

const { parseStepPlans } = await importDodGuard("lib", "step-plan-parse.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const statePath = (dir) => join(dir, "state.json");
// settle's record of a step, which act reads (settleCommand, actCommand).
const SETTLED_FILE = "settled.json";
// The id every pbi-*-work workflow gives the node that checks the worker's
// worktree before its first step; a run log names a failed node by it.
const WORKER_PREFLIGHT = "preflight";
const run =(cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

// review-pr scans with quality-guard, so a missing or disabled one would stop
// the first review after every earlier stage had already spent.
export function guardProblem(plugins) {
  const guard = plugins.find((plugin) => String(plugin.id).startsWith("quality-guard@"));
  if (!guard) {
    return "claude plugin list shows no quality-guard@ entry; review-pr cannot scan";
  }
  return guard.enabled ? "" : `quality-guard is disabled; run: claude plugin enable ${guard.id}`;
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

// A queue's tick runs in the repository's own checkout, with no worktree of
// its own (archon-shared/scripts/worker.mjs): it only reads GitHub, so it
// needs the repository its token can read, and nothing of the checkout. The
// worker run it starts proves the rest (checkoutReady), in its own worktree.
export function repositoryReady() {
  return waitOutOutage(() => repositoryOf(process.cwd()));
}

// Every tick runs this, and most ticks pick nothing, so it holds only the
// local checks and the one read that names the repository. What only a run
// that holds a root needs is proved once pick has picked one (provePicked).
// `dir` is the run's $ARTIFACTS_DIR. A tick that `inPlace` has no worktree to
// check.
export function preflight({ dir, queue, inPlace = false }) {
  ownersOf(queue);
  const repository = inPlace ? repositoryReady() : checkoutReady();
  mkdirSync(join(dir, "pbi"), { recursive: true });
  return { repository };
}

// The queues' preflight node: the checks above, after the node's pin step,
// and `dod_guard`, the dod-guard export that step took for this run, which
// every session of the run reads. quick-pbi, which the owner starts by hand,
// runs preflight alone and reads the owner's checkout. `--in-place=true` is
// a tick's, which has no worktree.
function queuePreflight(args) {
  const dodGuard = pinnedRoot();
  const inPlace = flagOption(args["in-place"] ?? "false", "--in-place");
  return { ...preflight({ ...args, inPlace }), dod_guard: dodGuard };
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

// This run's id, which Archon gives every node as WORKFLOW_ID.
function runId() {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error(
      "WORKFLOW_ID is not set; Archon sets it for every node of a run",
    );
  }
  return self;
}

// Why another live run of `workflow` keeps this one from taking work, or ""
// when none does.
function busyReason(workflow) {
  const busy = busyWith(liveRuns(process.cwd()), workflow, runId());
  return busy.length === 0 ? "" : `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
}

// What pick reports from the queue it read. While `todoLimit` Todo roots or
// more are ready for the build queue (route.mjs refineGate), the refine queue
// refines only what a root in flight waits for, and otherwise goes idle; a
// pick-only run says so too rather than name a root. The build queue starts
// no Todo root while `mergeLimit` roots or more wait for the merge queue
// (route.mjs mergeGate), but still resumes its other work. The merge queue
// has no gate. `held` is heldElsewhere's map.
export function pickFrom(queue, { classified, verdicts, held, preview, todoLimit = null, mergeLimit = null }) {
  const gates = {
    refine: () => refineGate(classified, todoLimit),
    build: () => mergeGate(classified, verdicts, mergeLimit),
  };
  const wait = gates[queue]?.() ?? "";
  const picked = pickRoot(queue, classified, verdicts, held, wait);
  const taken = preview ? "preview" : "picked";
  return { state: picked.issue === null ? "idle" : taken, ...picked };
}

// A run's one pick takes one root. It goes idle when another run of the same
// queue is live, or when pickFrom takes none; `workflow` is the queue's
// workflow name and WORKFLOW_ID this run's id, which Archon gives every node.
// With --pick-only=true it says which root it would take and changes nothing
// on GitHub, so the merge queue does not apply the closure plan either. A
// machine with too little RAM and page file left (`memoryMb`, memory.mjs) is
// busy as well, before any read starts: the next tick picks.
function choose(options) {
  const { workflow, pickOnly, memoryMb } = options;
  const busy = busyReason(workflow) || memoryShortfall(memoryMb);
  if (busy) {
    return { state: "busy", issue: null, reason: busy };
  }
  return pickRead({ ...options, preview: pickOnly === "true" });
}

// The pick's read of the Project, and the root it takes from it. A tick
// GitHub's API budget cannot pay for is busy, and so is one whose read runs
// past the pick's own limit, `deadline` (deadline.mjs): the next tick picks.
// `ranOut` says when that limit passed, and reask then skips the tick too.
// The read itself is pick-queue.mjs pickQueue's, which reads the whole
// Project only when GitHub changed since the repository's last snapshot or
// the queue has work. `held` is the tests' seam, and `seams` are pickQueue's.
export function pickRead(
  { queue, repository, dir, preview, todoLimit, mergeLimit, flow, deadline },
  { held = heldElsewhere, ...seams } = {},
) {
  const busy = (reason) => ({ state: "busy", issue: null, reason });
  const late = (error) => {
    const ranOut = new Date(error.deadline).toISOString();
    return { ...busy(error.message), ranOut };
  };
  const decide = ({ classified, verdicts }) => {
    const seen = { classified, verdicts, held: held(process.cwd()), preview };
    return pickFrom(queue, { ...seen, todoLimit, mergeLimit });
  };
  const picked = () => {
    const query = { queue, repository, dir, apply: !preview, flow, deadline, decide };
    return pickQueue(query, seams);
  };
  return unlessLate(() => unlessShort(picked, busy), late);
}

// --todo-limit belongs to the refine queue alone and --merge-limit to the
// build queue alone, and each must pass its own: the workflow input holds the
// one default. `name` is the option, and `owner` the queue it belongs to.
function queueLimit(options, name, owner) {
  if (options.queue === owner) {
    return countOption(options[name], name);
  }
  if (options[name] !== undefined) {
    const not = `not the ${options.queue} queue's`;
    throw new Error(`--${name} is the ${owner} queue's alone, ${not}`);
  }
  return null;
}

// Asks the machine how much memory is left and saves the answer to
// memory.json. Outside a run it fails first, so no PowerShell starts (#142).
function saveMemory(dir, at) {
  runId();
  const headroom = headroomMb();
  mkdirSync(dir, { recursive: true });
  const saved = { at, headroomMb: headroom, availableMb: availableMb() };
  writeJson(join(dir, "memory.json"), saved);
  return headroom;
}

// The choice is also written to pick.json for close, which runs even when
// this node fails and so cannot read its output.
// --flow is the queue's `flow` input: "spec" reads spec bodies as spec.mjs says.
// A picked root whose run cannot push or review (provePicked) fails the node
// before pick.json is written, so close reports a run that chose no root and
// holds nothing, as it did when preflight made those checks.
// pick.json keeps the pick's time `at` for idle.mjs. memory.json holds the
// RAM and page file left when the pick started (`headroomMb`, null when the
// machine did not say) and the RAM available then (`availableMb`). It is
// written first, so the folder of a pick that then timed out still says how
// short the machine was.
// The pick's own limit (deadline.mjs) counts from the start of this process,
// as close as it can get to the start of the node, whose timeout Archon counts.
function pickCommand(options) {
  const { queue, workflow, repository, dir, registry, "pick-only": pickOnly = "false", flow = "plan" } = options;
  ownersOf(queue);
  const todoLimit = queueLimit(options, "todo-limit", "refine");
  const mergeLimit = queueLimit(options, "merge-limit", "build");
  const at = new Date().toISOString();
  const memoryMb = saveMemory(dir, at);
  const deadline = performance.timeOrigin + PICK_MS;
  const tick = { queue, workflow, repository, dir, pickOnly, memoryMb };
  const rules = { todoLimit, mergeLimit, flow: flowOf(flow), deadline };
  // A connection lost during the pick ends the tick busy, and reask then skips
  // the tick too (`offline`). The next tick waits for it in its preflight.
  const take = () => {
    const chosen = choose({ ...tick, ...rules });
    provePicked(chosen, { queue, registry });
    return chosen;
  };
  const picked = unlessOffline(take, (reason) => ({ state: "busy", issue: null, reason, offline: true }));
  writeJson(join(dir, "pick.json"), { queue, repository, ...picked, at });
  if (pickOnly !== "true") {
    warnIdle({ queue, workflow, repository, picked, cwd: process.cwd() });
  }
  // `waiting` is for idle.mjs and `ranOut` for reask, which read them from
  // pick.json. `unchangedSince` names the saved snapshot a fire that found
  // nothing read.
  const { waiting: _waiting, ranOut: _ranOut, offline: _offline, unchangedSince: _unchanged, ...shown } = picked;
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

// What the step's later nodes read about the root besides its route:
// whether its pull request has its one review, and its flow and build.
function routeFacts({ classified, verdicts }, number, read) {
  const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
  return {
    reviewed: verdicts.get(number)?.reviewed === true,
    flow: group?.flow ?? read,
    build: group?.build ?? "plan",
  };
}

// One step's route for the root the run holds. It is written beside the
// history so close can tell a run that stopped from one that did not.
// When GitHub's API budget is too low to read the Project, the route stops
// with the root still in this queue, so close leaves it unparked and the
// queue's next run carries on with it. A route that runs a stage carries
// the directions waiting on the root (pending.mjs), and stops when their
// read finds the issue gone. `queueOf` and `pendingOf` are the tests' seams.
export function routeOf(options, seams = {}) {
  const { queue, repository, dir, issue, history, flow = "plan" } = options;
  const { queueOf = readQueue, pendingOf = readPending } = seams;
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
  const readIt = () => pendingOf(repository, number);
  const directions = pendingFor(routed.action, number, readIt);
  if (directions.stop) {
    return stopped(directions.stop);
  }
  // A route that stops leaves the reroute unfollowed; the run ends anyway.
  if (pending && routed.action !== "stop") {
    pending.followed = true;
    writeJson(join(dir, REROUTE_FILE), reroutes);
  }
  const facts = routeFacts(queued, number, read);
  const chose = routed.chose ?? "";
  return { ...routed, ...noteOf(directions, routed.note), ...facts, chose };
}

// A route reads GitHub and repairs it only as the closure plan says, so it runs
// again once a lost connection is back, and the worker loses no work to it.
// ASSUMPTION: the next read of the Project shows whatever the cut-off try
// already applied, so no repair is made twice.
function routeCommand(options) {
  const out = waitOutOutage(() => routeOf(options));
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
// `assess` names the file that holds assess's choice, not the choice: a long
// one outgrows a Windows command line (32,767 characters).
function fitCommand({ queue, issue, assess, reviewed, build = "plan" }) {
  const picked = readJson(assess);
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

// Why close leaves a root as it is without reading its queue again, or null:
// its last route stopped, a provider limit stopped the run, or the worker's
// own preflight failed before any step ran.
function stoppedReason(dir) {
  const last = join(dir, "route.json");
  const route = existsSync(last) ? readJson(last) : null;
  return route?.action === "stop" ? (route.reason ?? "") : null;
}

const RESUMED = "the run's discoveries post when the resumed run closes";
const limitReason = (limit) =>
  limit ? `${waitReason(limit)}; ${RESUMED}` : null;

function preflightReason(failed, number) {
  if (failed?.node !== WORKER_PREFLIGHT) {
    return null;
  }
  const said = failed.error || "Archon recorded no error for it";
  const error = said.split(/\r?\n/u)[0];
  const ran = `the worker's ${WORKER_PREFLIGHT} failed before any step ran`;
  return `${ran}: ${error}; #${number} stays as it was`;
}

// A step that lost its connection, or the model's provider, says nothing about
// the root, so the root stays unparked and the next tick carries it on. Parking
// it would spend its one retry (ask.mjs holdKind) on an outage.
function outageReason(failed, number) {
  const dropped = failed && (isNetworkFailure(failed.error) || /provider reported transient/iu.test(failed.error));
  return dropped ? `${failed.node} lost its connection; #${number} stays as it was, and the next tick carries it on` : null;
}

// A run whose last route was not stop either used every step it had or
// failed in one; a fresh route says whether the root still waits for this
// queue. If so, the root is held quietly (holdIssue), so the next run that
// takes it starts fresh instead of picking it up mid-way, and nobody is
// asked. A route that stopped leaves the root as it is: it left this queue,
// or it is still here because GitHub's API budget ran low or GitHub lost the
// issue for a moment, and the next run takes it then. A worker whose own
// preflight failed (its worktree was not usable, or a read it makes failed)
// ran no step, which says nothing about the root, so the root stays unparked
// for the next tick, as it did when the queue's preflight ran before its pick
// and a failure took no root. `queueOf`, `parks` and `failedOf` are the
// tests' seams for the Project read, holdIssue's GitHub calls and the run
// log's failed step; close passes none.
export function settleRoot(root, seams = {}) {
  const { queueOf = readQueue, parks, failedOf = runFailedStep } = seams;
  const { queue, repository, dir, past, number, limit, max } = root;
  const failed = failedOf();
  const stays =
    stoppedReason(dir) ?? limitReason(limit) ?? preflightReason(failed, number) ?? outageReason(failed, number);
  if (stays !== null) {
    return { fields: { parked: false, issue: number, reason: stays }, code: 0 };
  }
  // A root this run could not read again for want of API budget is left
  // unparked, as a provider limit leaves it, for the next run to take.
  const unread = (reason) => ({ fields: { parked: false, issue: number, reason: `${reason}; the root stays unparked` }, code: 0 });
  const read = () => queueOf({ queue, repository, dir, only: number });
  const queued = unlessShort(read, unread);
  if (queued.fields) {
    return queued;
  }
  const { classified, verdicts } = queued;
  const fresh = routeRoot(queue, classified, verdicts, past, number, null, handoffReader(repository, number, classified));
  const decision = capped(queue, fresh, past.filter((step) => step.issue === number).length, max, failed);
  if (!decision.park) {
    return { fields: { parked: false, issue: number, reason: fresh.reason }, code: 0 };
  }
  // A hold that names the failed step and its error needs no pointer to the log.
  const why = decision.named ? decision.blocked : `${decision.blocked} Archon's log of that run says why.`;
  const held = holdIssue({ repository, issue: number, reason: why }, parks);
  const fields = { parked: held.ok, issue: number, reason: decision.blocked, problem: held.problem ?? "" };
  return { fields, code: held.ok ? 0 : 1 };
}

// The stages' discovery records go to the root as one comment, even when
// settling failed. A post that fails is a problem in the report, and the
// records stay in the run's artifacts. A run is posted once, so a run a
// provider limit paused leaves the post to the close Archon runs again on
// resume, which then carries the resumed stages' records too. Posted records
// move to discoveries-<root>, so a close Archon runs again does not read them
// as new.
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

// The root the run closed, or why it took none, for report, which cannot
// read a failed close's output. A close Archon runs again on resume replaces
// its root's entry.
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
// `--max-steps` is the queue's step limit (the steps loop's max_iterations).
// The run ends after close: the trigger's next fire takes the next root.
function closeCommand({ dir, "max-steps": maxSteps }) {
  const max = Number(maxSteps);
  if (!Number.isInteger(max) || max < 1) {
    throw new Error(`close needs --max-steps, the queue's step limit, as a whole number; got ${maxSteps}`);
  }
  mkdirSync(dir, { recursive: true });
  const chosen = join(dir, "pick.json");
  const past = historyOf(join(dir, "history.json"));
  // close prints every field but the pick's state, which pick shows and
  // roots.json keeps for report.
  const done = (fields, code = 0, released = "") => {
    const { state, ...rest } = fields;
    const steps = past.filter((step) => step.issue === fields.issue);
    const shown = { discoveries: 0, ...rest, released, steps };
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
    // A step the outage stopped leaves close in the same outage, so it waits
    // for GitHub before it settles the root and posts the discoveries.
    if (isNetworkFailure(runFailedStep()?.error ?? "")) {
      waitOutOutage(reachGitHub);
    }
    settled = settleRoot({ queue, repository, dir, past, number, limit, max });
  } finally {
    freed = letGo(process.cwd());
    shared = share({ queue, repository, dir, number, limit });
  }
  const problem = [settled.fields.problem, freed.problem, shared.problem].filter(Boolean).join("; ");
  const fields = { state, ...settled.fields, discoveries: shared.discoveries, ...(problem ? { problem } : {}) };
  return done(fields, freed.problem || shared.problem ? 1 : settled.code, freed.released);
}

// The result of a run: the root it took, as its close reported it, or why it
// took none, and that root's issue as the list of roots.
// daily-review reads state idle or busy, the issue and a "#<n> is held"
// reason from every top-level output, and the roots list for the issue the
// run worked on. The root's full close is in roots.json.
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

// --- The tick and its worker (archon-shared/scripts/worker.mjs) ---

const WORK_FILE = "work.json";

// The worker run's first node. The tick that started it chose the root and
// read the Project, and left both in its own run folder: pick.json under pbi/,
// the Project snapshots, the plugin list review-prep reads and the dod-guard
// pin. A copy of that folder puts the worker where the queue run used to be
// after its pick, so its preflight, steps, close and report are the queue's
// own, unchanged. The copy leaves out the tick's github-reads.jsonl, which the
// daily review counts under the tick (copyTickFolder). Prints the pick's state,
// issue and reason, which the steps read as pick's output.
export function adoptCommand({ source, dir }) {
  const from = resolve(source);
  if (from === resolve(dir)) {
    throw new Error("--source is this run's own folder; it must be the tick's");
  }
  const chosen = join(from, "pbi", "pick.json");
  if (!existsSync(chosen)) {
    throw new Error(`${from} holds no pbi/pick.json: the tick that started this run chose no root`);
  }
  const { state, issue, reason } = readJson(chosen);
  if (state !== "picked") {
    throw new Error(`the tick that started this run chose no root (${state}: ${reason}), so there is nothing to do`);
  }
  copyTickFolder(from, dir);
  return JSON.stringify({ state, issue, reason });
}

// The tick's node after its pick that found work: starts the worker run for
// the picked root, in the repository's own checkout, and goes on once Archon
// has built that run's worktree. When Archon cannot build it, in one of the
// two ways work.mjs names, this prints outcome "gave-up" and the tick ends
// completed, with the root left as it was; any other failure fails the node.
// `--source` is the tick's own run folder, which the worker copies (adopt).
function workCommand({ queue, workflow, dir, source, flow = "plan" }) {
  ownersOf(queue);
  const worker = workerOf(workflow);
  if (!worker) {
    throw new Error(`${workflow} has no worker run`);
  }
  const tick = process.env.WORKFLOW_ID;
  if (!tick) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const chosen = readJson(join(dir, "pick.json"));
  if (chosen.state !== "picked") {
    throw new Error(`the pick chose no root (${chosen.state}), so there is no worker to start`);
  }
  const inputs = [`source=${resolve(source)}`, `issue=${chosen.issue}`, `flow=${flowOf(flow)}`];
  const started = startWorker({ worker, tick, issue: chosen.issue, inputs, folder: process.cwd() });
  writeJson(join(dir, WORK_FILE), started);
  const reason = started.reason ?? `worker run ${started.run} builds #${chosen.issue} in a worktree of its own`;
  return JSON.stringify({ outcome: started.outcome, issue: chosen.issue, run: started.run, reason });
}

// The tick's close: what the run did, for report. A tick that took no root
// says why, as a queue run's close does; a tick whose worker started names the
// worker run, which holds the root from there on and closes it itself; a tick
// that gave up for its worktree is busy, as a tick short of API budget or
// memory is, so daily-review counts it as a tick given up and not as a
// failure, and it names no root, because the root was left as it was.
export function tickCommand({ dir }) {
  mkdirSync(dir, { recursive: true });
  const done = (fields) => {
    const { state, ...rest } = fields;
    const shown = { parked: false, discoveries: 0, released: "", steps: [], ...rest };
    recordRoot(dir, { state, ...shown });
    return JSON.stringify(shown, null, 2);
  };
  const chosen = join(dir, "pick.json");
  if (!existsSync(chosen)) {
    return done({ state: "none", issue: null, reason: "the run chose no root; its log says why" });
  }
  const { state, issue, reason } = readJson(chosen);
  if (state !== "picked") {
    return done({ state, issue, reason: `${state}: ${reason}` });
  }
  const worked = join(dir, WORK_FILE);
  if (!existsSync(worked)) {
    return done({ state, issue, reason: `#${issue} was chosen, but its worker run did not start; the run's log says why` });
  }
  const work = readJson(worked);
  if (work.outcome === "gave-up") {
    return done({ state: "busy", issue: null, reason: `busy: ${work.reason}` });
  }
  const building = work.pending ? " (its worktree was still being built when this tick ended)" : "";
  return done({ state, issue, reason: `#${issue} is built by worker run ${work.run} in a worktree of its own${building}` });
}

// A queue never discards a stage's work. A stage that stopped with edits in
// the checkout has them kept as a commit on a pushed kept/ branch, apart from
// the issue's branch, which keeps its tip: the next run redoes the cut-off
// task from the start of its step plan, and the pull request shows only
// finished tasks (kept.mjs, #88). The checkout is then clean. Every commit of
// the issue's branch that only the checkout holds goes to GitHub too
// (publish.mjs publishBranch), so the work outlives the run and the next
// switch to the branch finds it level with GitHub. A red test of the
// test-first build stays off the branch, on a kept/ branch of its own.
// Returns `kept`, the commit that saved the leftovers and the branch that
// holds it on GitHub, or null, and `published`, what publishBranch did, or
// null when the checkout is not on the issue's branch.
function keepWork(repo, step) {
  const dirty = changedPaths(repo).length > 0;
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith(`codex/${step.issue}-`)) {
    if (dirty) {
      throw new Error(
        `${step.owner} left uncommitted paths on ${branch || "a detached HEAD"}, not #${step.issue}'s branch`,
      );
    }
    return { kept: null, published: null };
  }
  // The leftovers go first: the kept commit sits on the stage's own commits,
  // so they reach GitHub with it even when the push of the branch fails.
  const kept = dirty ? keepLeftovers(repo, { issue: step.issue, owner: step.owner }) : null;
  const published = publishBranch(repo, { branch, issue: step.issue });
  return { kept, published };
}

// A step a provider limit cut off did not finish, so it stays out of the
// history, and Archon runs it again at the reset. Its leftovers are still
// kept, so the resumed stages start from a clean checkout, and its commits
// are on GitHub before Archon runs it again, as after any other stop.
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
  const { kept, published } = keepWork(repo, step);
  const limit = runLimitStop();
  // `published` says in the run's log where the branch's local commits went.
  const pushed = published ? publishNote(published) : "";
  const print = (fields, code = 0) => {
    const out = JSON.stringify({ decision: "none", step, parked: false, published: pushed, ...fields });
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
  const used = settleMarks({ repository, pick: joined.pick, step });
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
// in a test, its `isOpen` for the read of whether a wait's issue is open;
// Archon's act node passes none.
export function actCommand({ queue, repository, dir, repo }, parks) {
  const stop = readJson(join(dir, SETTLED_FILE));
  const reroutes = reroutesOf(dir);
  const answer = join(dir, RESOLVED_FILE);
  const resolved = resolvedOf(existsSync(answer) ? readFileSync(answer, "utf8") : null);
  const isOpen = (ref) => (parks?.isOpen ?? issueOpen)(repository, ref);
  const takes = (to) => takesIssues(runProcess, to);
  const decided = { queue, repository, issue: stop.issue, decision: stop, resolved, reroutes, isOpen, takesIssues: takes };
  const chosen = resolution(decided);
  const acted = { rerouted: false, owner: "", parked: false, asked: false, waits_on: "", moved_to: "", problem: "" };
  if (chosen.reroute) {
    writeJson(join(dir, REROUTE_FILE), [...reroutes, chosen.reroute]);
    return { out: JSON.stringify({ ...acted, rerouted: true, owner: chosen.reroute.owner }), code: 0 };
  }
  if (chosen.wait) {
    const held = holdWithFollowUp({ ...decided, ...chosen.wait }, parks);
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

// pbi-ask's first node. The wait nodes read node outputs, and a top-level
// input reaches only the environment. A spec question (questions.mjs) saves
// the issue's questions as they read now, for the loop that asks them one at
// a time.
// `shown` is what the owner reads for a single question: the question under
// the issue's title and a link to it (ask.mjs headed). `text` stays the
// question alone, which the answer comment quotes.
function questionCommand({ repository, issue, question, dir }) {
  const text = String(question ?? "").trim();
  if (!text) {
    throw new Error(`pbi-ask for #${issue} was started without a question`);
  }
  if (!isSpecQuestion(text)) {
    const shown = headed({ repository, issue, title: issueTitle(repository, issue), question: text });
    return JSON.stringify({ kind: "question", text, shown, count: 0 });
  }
  // The loop shows each spec question under a heading of its own
  // (questions.mjs nextQuestion), so nothing is added to this text.
  const asked = questionsShown({ repository, issue: issueOf(issue), question: text, dir });
  return JSON.stringify({ ...asked, shown: asked.text });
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
// The owner's answer must reach the issue: two that an outage lost on
// 2026-12-14 were asked again. So each write here waits for the connection.
// postAnswer posts nothing twice, and an unpark that ran already changes nothing.
function answerCommand({ repository, issue, question, answer }) {
  const number = issueOf(issue);
  waitOutOutage(() => postAnswer(repository, number, question, answer));
  const released = waitOutOutage(() => parkIssue({ action: "unpark", repository, issue: number }));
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
// `result` names the file that holds the attempt's report, which a long one
// keeps off the command line.
function recordCommand({ dir, repo, task, model, result }) {
  const state = readJson(statePath(dir));
  const { outcome, summary } = readJson(result);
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
    preflight: (args) => JSON.stringify(queuePreflight(args)),
    pick: pickCommand,
    reask: (args) => JSON.stringify(reaskOf(args, { busy: busyReason })),
    route: routeCommand,
    fit: fitCommand,
    close: closeCommand,
    adopt: adoptCommand,
    work: workCommand,
    tick: tickCommand,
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
