// State and reason for a single root, before ledger rows and ordering are assembled.
import { holderOf, queueOf } from "./route.mjs";
import { runLine } from "./ledger-running.mjs";
import { stateOf } from "./ledger-holds.mjs";
import { followUpState, heldState } from "./ledger-parked-state.mjs";

const ISSUE_QUEUES = new Set(["refine", "build", "merge"]);

function stuckQueue(queueRow) {
  return ["missing", "blocked", "silent", "stalled"].includes(queueRow?.state);
}

// The live queue run that picked `issue`, if any. `pick` is the run's pick.json.
function workingRun(live, issue) {
  return live.find((run) => run.pick?.issue === issue &&
    run.workflow_name.startsWith("pbi-") && run.workflow_name.endsWith("-queue"));
}

// A run that works on a root, as the root's state.
function runState(run, now, how) {
  const { stalled, detail } = runLine(run, now, how);
  return { state: stalled ? "stuck" : "working", queue: run.workflow_name, run: run.id, detail };
}

// A root whose issue branch is checked out somewhere, so queue `at` cannot take it.
function branchHeldState(at, [branch, path], { live, now }) {
  const owner = live.find((liveRun) => liveRun.working_path && samePath(liveRun.working_path, path));
  if (!owner) {
    const detail = `its branch ${branch} is checked out in ${path}, which no live run uses`;
    return { state: "stuck", queue: at, detail };
  }
  return runState(owner, now, "has its branch checked out");
}

// A root that waits for one of the issue queues.
function queuedState(at, group, context) {
  const queueRow = context.queues.find((row) => row.queue === at);
  if (stuckQueue(queueRow)) {
    return { state: "stuck", queue: at, detail: `the ${at} queue cannot run: ${queueRow.detail}` };
  }
  const holder = holderOf(context.held, group);
  const waiting = { state: "queued", queue: at, detail: `waits for the ${at} queue` };
  return holder ? branchHeldState(at, holder, context) : waiting;
}

// The state of a root that no run works on, by the queue it is at.
function stateAt(at, group, context) {
  if (at === "held") {
    return heldState(group, context);
  }
  if (at === "follow-up") {
    return followUpState(group, context);
  }
  if (!ISSUE_QUEUES.has(at)) {
    return { state: "stuck", queue: null, detail: `its Project status is ${group.status}, which no queue takes` };
  }
  return queuedState(at, group, context);
}

const completedRoot = (at, issue) => at === "done" || stateOf(issue) === "closed";

// What happens to one root, before the build queue's rule that Todo roots wait
// behind an unfinished branch, which needs the other roots' answers first.
export function rootState(group, context) {
  const { readiness, live, issues, now } = context;
  const issue = group.rootIssueNumber;
  const run = workingRun(live, issue);
  if (run) {
    return runState(run, now, "took it");
  }
  const verdict = readiness.get(issue);
  const at = queueOf(group, verdict?.ready === true, verdict?.independentPolicy);
  // A closed root needs nothing from any queue, even while the classifier
  // still holds it for missing delivery evidence (write-off #64 and dod-guard
  // #1270, both closed as completed, read as stuck before 2026-12-05).
  if (completedRoot(at, issues.get(issue))) {
    return { state: "done" };
  }
  if (at === "held" && verdict?.independentPolicy) {
    return { state: "stuck", queue: null, detail: verdict.reason };
  }
  return stateAt(at, group, context);
}

const samePath = (a, b) => a.replace(/[\\/]+/gu, "/").toLowerCase() === b.replace(/[\\/]+/gu, "/").toLowerCase();
