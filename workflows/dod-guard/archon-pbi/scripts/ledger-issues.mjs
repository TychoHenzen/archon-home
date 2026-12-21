// One row per open issue: what happens to it next, and who or what it waits
// for. Also the pull requests that no issue owns.

import { awaitedOf, holdOf } from "./parks.mjs";
import { referenceOf } from "./result-follow-up.mjs";
import { holderOf, inFlightRoots, queueOf, startable } from "./route.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { runLine } from "./ledger-running.mjs";
import { stateOf, heldWithoutPark, settleWaits } from "./ledger-holds.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

const ISSUE_QUEUES = new Set(["refine", "build", "merge"]);

function stuckQueue(queueRow) {
  return ["missing", "blocked", "silent", "stalled"].includes(queueRow?.state);
}

// The live queue run that picked `issue`, if any. `pick` is the run's pick.json.
function workingRun(live, issue) {
  return live.find((run) => run.pick?.issue === issue && run.workflow_name.startsWith("pbi-") && run.workflow_name.endsWith("-queue"));
}

function askingRun(live, issue) {
  return live.find((run) => run.workflow_name === "pbi-ask" && String(run.inputs?.issue) === String(issue));
}

// Open issues of the repository that are not on its Project. The queues read
// only the Project, so no queue ever sees one of these: on 2026-12-05
// CardCleaner #585 and its 17 sub-issues, and 15 dod-guard issues, sat there.
export function offProject(openIssues, items, repository) {
  const here = (name) => String(name ?? "").toLowerCase() === String(repository ?? "").toLowerCase();
  const onBoard = new Set(
    (items ?? []).filter((item) => item.contentType === "Issue" && here(item.content?.repository)).map((item) => item.content.number),
  );
  return (openIssues ?? [])
    .filter(({ number }) => !onBoard.has(number))
    .map(({ number, title }) => ({
      issue: number,
      title: title ?? "",
      status: null,
      pull: null,
      run: null,
      state: "stuck",
      queue: null,
      detail: "open, but not on the repository's GitHub Project, so no queue sees it",
    }));
}

// What a root that carries a park waits for. `parks` are its park comments and
// `asked` the live pbi-ask run that holds its question, if any. A root may be
// asked about with no park left, when the owner deleted the comment by hand
// while the question still waits in Archon.
function parkedState(parks, asked) {
  if (asked) {
    const detail = parks[0]?.blocked ?? "a question to you waits in Archon";
    return { state: "asking", queue: null, run: asked.id, detail };
  }
  // A quiet hold asks no one on purpose: reask releases it once, and a
  // root held again stays held until someone deletes the comment.
  const hold = holdOf(parks.at(-1).blocked);
  if (hold) {
    return hold.stuck
      ? {
          state: "stuck",
          queue: null,
          detail: `stopped again after its retry, so the workflow stopped trying: ${hold.reason}`,
        }
      : { state: "queued", queue: null, detail: `held; the build queue's next run tries it again: ${hold.reason}` };
  }
  // A wait asks no one on purpose: the build queue's reask lifts it once
  // the issue it names closes.
  const wait = awaitedOf(parks.at(-1).blocked);
  if (wait) {
    return {
      state: "queued",
      queue: null,
      detail: `waits for ${wait.on} to close, then goes back to its queue: ${wait.reason}`,
    };
  }
  return { state: "stuck", queue: null, detail: `parked, and nothing is asking you: ${parks[0].blocked}` };
}

// A follow-up changes no code, so none of the issue queues takes it; the
// follow-up queue runs its command each day once the issue it follows has
// closed. When that queue asks the owner, it parks the follow-up on the
// question and checks it no more, so a follow-up with a park, or one that a
// pbi-ask run asks about, reads like any other root parked on a question.
function followUpState(group, { live, issues }) {
  const issue = group.rootIssueNumber;
  const parks = parkedRecords(issues.get(issue)?.comments ?? []);
  const asked = askingRun(live, issue);
  if (parks.length > 0 || asked) {
    return parkedState(parks, asked);
  }
  const follows = referenceOf(group.followUp.follows);
  const detail = `a follow-up of ${follows}: pbi-follow-up-queue checks its result once ${follows} has closed`;
  return { state: "queued", queue: null, detail };
}

// What happens to one root, before the build queue's rule that Todo roots wait
// behind an unfinished branch, which needs the other roots' answers first.
function rootState(group, context) {
  const { readiness, live, held, issues, queues, now } = context;
  const issue = group.rootIssueNumber;
  const run = workingRun(live, issue);
  if (run) {
    const { stalled, detail } = runLine(run, now, "took it");
    return { state: stalled ? "stuck" : "working", queue: run.workflow_name, run: run.id, detail };
  }
  const at = queueOf(group, readiness.get(issue)?.ready === true);
  // A closed root needs nothing from any queue, even while the classifier
  // still holds it for missing delivery evidence (write-off #64 and dod-guard
  // #1270, both closed as completed, read as stuck before 2026-12-05).
  if (at === "done" || stateOf(issues.get(issue)) === "closed") {
    return { state: "done" };
  }
  if (at === "held") {
    const parks = parkedRecords(issues.get(issue)?.comments ?? []);
    return parks.length === 0 ? heldWithoutPark(group, context) : parkedState(parks, askingRun(live, issue));
  }
  if (at === "follow-up") {
    return followUpState(group, context);
  }
  if (!ISSUE_QUEUES.has(at)) {
    return { state: "stuck", queue: null, detail: `its Project status is ${group.status}, which no queue takes` };
  }
  const queueRow = queues.find((row) => row.queue === at);
  if (stuckQueue(queueRow)) {
    return { state: "stuck", queue: at, detail: `the ${at} queue cannot run: ${queueRow.detail}` };
  }
  const holder = holderOf(held, group);
  if (holder) {
    const [branch, path] = holder;
    const owner = live.find((liveRun) => liveRun.working_path && samePath(liveRun.working_path, path));
    if (!owner) {
      return { state: "stuck", queue: at, detail: `its branch ${branch} is checked out in ${path}, which no live run uses` };
    }
    const { stalled, detail } = runLine(owner, now, "has its branch checked out");
    return { state: stalled ? "stuck" : "working", queue: owner.workflow_name, run: owner.id, detail };
  }
  return { state: "queued", queue: at, detail: `waits for the ${at} queue` };
}

const samePath = (a, b) => a.replace(/[\\/]+/gu, "/").toLowerCase() === b.replace(/[\\/]+/gu, "/").toLowerCase();

function openPullOf(pullRequests, issue) {
  return pullRequests.find((pull) => pull.state === "open" && pull.head?.ref?.startsWith(`codex/${issue}-`))?.number ?? null;
}

// Every root's row. Todo roots the build queue withholds behind a root in
// flight (route-next.mjs startable) are queued while that root moves, and stuck
// while it does not.
export function issueStates(context) {
  const { groups, pullRequests } = context;
  const states = new Map(groups.map((group) => [group.rootIssueNumber, rootState(group, context)]));
  settleWaits(states);
  const [withholding] = inFlightRoots(groups);
  for (const group of groups) {
    const row = states.get(group.rootIssueNumber);
    if (row.state !== "queued" || row.queue !== "build" || startable("build", groups)(group)) {
      continue;
    }
    const blocker = withholding.rootIssueNumber;
    const stuck = states.get(blocker)?.state === "stuck";
    states.set(group.rootIssueNumber, {
      ...row,
      state: stuck ? "stuck" : "queued",
      detail: stuck
        ? `waits behind #${blocker}'s unfinished branch, and #${blocker} is stuck`
        : `waits for the build queue, after #${blocker}'s unfinished branch`,
    });
  }
  return groups
    .map((group) => {
      const { awaits, ...state } = states.get(group.rootIssueNumber);
      return {
        issue: group.rootIssueNumber,
        title: context.issues.get(group.rootIssueNumber)?.title ?? "",
        status: group.status,
        pull: openPullOf(pullRequests, group.rootIssueNumber),
        run: null,
        ...state,
      };
    })
    .filter((row) => row.state !== "done");
}

// Pull requests no issue owns: no queue reviews or merges them.
export function unownedPulls(unlinked) {
  return (unlinked ?? []).map(({ number, headRef }) => ({
    number,
    headRef,
    detail: "no issue owns it, so no queue will review or merge it",
  }));
}
