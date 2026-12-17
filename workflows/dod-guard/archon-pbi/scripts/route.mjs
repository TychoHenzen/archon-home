// The queue decisions that need no model: which queue owns a root, which root
// a queue takes next, what one step of a queue does to the root it holds, and
// when a step parks its root instead of running again.
//
// dod-guard's queue classifier sorts the roots, and each root's GitHub state
// alone decides its queue, so no two queues ever hold the same root:
//
// - refine: a Backlog root, or a Todo root whose body fails refinement or that
//   has a reply from the owner no refinement has read (reply.mjs).
// - build: a Todo root, an In Progress root with no pull request yet, or a
//   Todo root held only by its own unfinished delivery branch.
// - merge: an In Progress root whose draft pull request exists (ready.mjs
//   says when). From there the merge queue owns the one review, its fix and
//   the merge (owner, 2026-12-01).
//
// No queue keeps a record of its own. Every step re-reads GitHub, and the
// run's history (one entry per finished step) is its only memory.

export const QUEUES = ["refine", "build", "merge"];

// Whether `build` (spec.mjs buildOf) is one of the two spec builds, test
// first or plain. Both start from the root's own branch, need no assess
// before they run, and end at a draft pull request on dod-guard's ordinary
// path.
export const specBuild = (build) => build === "tdd" || build === "plain";

// The owners each queue runs on the root it holds. assess picks among the
// In Progress owners; one outside this list contradicts the facts that put
// the root in this queue. The build queue reaches refine only through a
// missing step plan (todoRoot).
const OWNERS = {
  refine: ["refine"],
  // The build queue stops at the draft pull request. A spec root's build
  // (tdd.mjs) opens it itself, inside its next-ticket step.
  build: ["refine", "next-ticket", "submit-draft-pr"],
  // A pull request gets one review (fit refuses a second), then its fix, then the merge.
  merge: ["next-ticket", "conflict-triage", "submit-draft-pr", "review-pr", "fix-pr-review", "repair-check", "complete-pr"],
};

// What a reader of a park comment calls each stage. The owner ids are the
// workflow's names and mean nothing on an issue.
const STAGE_NAMES = {
  refine: "refinement",
  "next-ticket": "implementation",
  "submit-draft-pr": "draft pull request",
  "review-pr": "code review",
  "fix-pr-review": "review fix",
  "complete-pr": "merge",
  "conflict-triage": "merge conflict",
  "repair-check": "failed-check repair",
  assess: "next-step choice",
  // A step whose route parked the root, and one whose next-step choice fit
  // turned into a stop, ran no stage of their own.
  park: "routing check",
  blocked: "next-step choice",
};

export function stageName(owner) {
  return `the ${STAGE_NAMES[owner] ?? owner} stage`;
}

// The same name opening a sentence.
export function openingStageName(owner) {
  const name = stageName(owner);
  return name[0].toUpperCase() + name.slice(1);
}

export function ownersOf(queue) {
  const owners = OWNERS[queue];
  if (!owners) {
    throw new Error(`unknown queue ${queue}; expected one of ${QUEUES.join(", ")}`);
  }
  return owners;
}

// A Todo root held only by its own pushed delivery branch, which has no pull
// request: work that started and stopped, not new work. The classifier holds
// it (queue-readiness.mjs readyDecision), and no queue took it, so it held
// back every other Todo root as well. It reaches Todo with a branch when
// refinement corrects its plan and moves it to Todo (#480 on 2026-11-25),
// or when a person moves it. next-ticket adopts the branch and sets it In
// Progress again. queue.mjs classify sets `unfinishedTodo` only when nothing
// but that branch holds the root.
export function unfinishedTodo({ kind, unfinishedTodo: branchOnly }) {
  return kind === "hold" && branchOnly === true;
}

// `ready` is ready.mjs's verdict, read only for In Progress roots.
export function queueOf(group, ready = false) {
  const { kind, status } = group;
  if (kind === "complete") {
    return "done";
  }
  // A follow-up changes no code, so no queue refines or builds it, whatever
  // its Project status or a reply on it. pbi-follow-up-queue runs its command
  // once the issue it follows has closed (result-follow-up.mjs).
  if (group.followUp) {
    return "follow-up";
  }
  if (unfinishedTodo(group)) {
    return "build";
  }
  if (kind === "hold") {
    // A Backlog root held only by issues the build queue can take next is
    // refined one step ahead of them (queue.mjs aheadOf).
    return group.ahead ? "refine" : "held";
  }
  if (kind === "needs-refinement" || status === "Backlog") {
    return "refine";
  }
  if (status === "Todo") {
    return "build";
  }
  if (status === "In Progress") {
    return ready ? "merge" : "build";
  }
  // ASSUMPTION: the classifier marks every other status eligible only by
  // mistake; no queue takes such a root, so it waits where a person sees it.
  return "none";
}

// The order a queue takes its roots in, before Project order. The build
// queue resumes In Progress work first, the furthest along ahead of the rest,
// as dod-guard's classifier ranks them (selectGroup in queue-classifier.mjs),
// and a Todo root with an unfinished branch beside In Progress work with no
// pull request. Of the Todo roots it starts the owner's before the ones
// pbi-discovery-queue filed (queue.mjs `discovered`), whatever their Project
// order (owner, 2026-12-04): discovery filed issues faster than the build
// delivered them, and they went ahead of the owner's own work. The refine
// queue refines first what a root in flight waits for, since that root can
// move no further until it is built, then mends a Todo root's body, then
// refines new Backlog. `waited` says whether a root in flight waits for the
// group (waitedFor).
const RANK = {
  refine: (group, waited) => {
    if (waited(group)) {
      return 0;
    }
    return group.kind === "needs-refinement" ? 1 : 2;
  },
  build: (group) => {
    if (group.status === "In Progress") {
      return group.openPullRequest ? 0 : 1;
    }
    if (unfinishedTodo(group)) {
      return 1;
    }
    return group.discovered ? 3 : 2;
  },
  merge: () => 0,
};

const readyOf = (readiness, group) => readiness.get(group.rootIssueNumber)?.ready === true;

// The roots in flight, in Project order: each waits with its own pushed
// delivery branch and no pull request (queue.mjs classify `inFlight`).
export const inFlightRoots = (groups) => groups.filter((group) => group.inFlight).sort((a, b) => a.order - b.order);

// Whether a root in flight waits for any issue of the group, as a blocker,
// the issue its park waits on, or what those wait for in turn (queue.mjs
// awaitedBy). A group built by hand without `members` is its root alone.
export function waitedFor(groups) {
  const awaited = new Set(inFlightRoots(groups).flatMap(({ awaits }) => awaits ?? []));
  return (group) => (group.members ?? [group.rootIssueNumber]).some((number) => awaited.has(number));
}

// Whether the roots in flight hold the build queue's Todo roots back. One
// root in flight that waits for the owner's answer, or that the workflow
// stopped trying after two stops, holds nothing back
// (queue.mjs classify `asking`): only a person ends that wait, and on
// 2026-12-09 and 2026-12-10 write-off's build queue stood idle for five and
// six hours behind one question while refined Todo roots waited (owner,
// 2026-12-11). The root started beside it is In Progress, which the queue
// resumes before any Todo root, and once it waits too there are two roots
// in flight and no third starts. So at most two branches are half built,
// not the four of 2026-12-01 to 2026-12-03.
export function heldByFlight(groups) {
  const flights = inFlightRoots(groups);
  return flights.length > 1 || flights.some((group) => group.asking !== true);
}

// While roots in flight hold Todo roots back (heldByFlight), the build queue
// starts no Todo root, so new
// work never buries half-built work; In Progress roots still resume, and so
// does a Todo root held only by its own branch, which has no status of its
// own. A Todo root that a root in flight waits for still starts: otherwise
// neither could ever move. `gated` is true while mergeGate holds every Todo
// root back, the ones a root in flight waits for included: the merge queue
// never waits on the build queue, so the gate opens again once it merges.
// For the refine queue, `gated` is true while refineGate holds it back, and
// it then still refines what a root in flight waits for, and a Todo root with
// an owner's reply (reply.mjs `replied`): that root is refined already, leaves
// the build queue's Todo roots until refinement has read the reply, and so
// cannot make refinement outrun the build. Write-off showed
// why on 2026-12-05: eight refined Todo roots waited behind a root in flight,
// so the build queue would start none of them, the refine gate counted all
// eight and stayed shut, and the Backlog issue the root in flight waited for
// could never be refined. The merge queue starts no delivery, so neither
// hold applies to it.
export function startable(queue, groups, gated = false) {
  const waited = waitedFor(groups);
  if (queue === "refine") {
    return (group) => !gated || waited(group) || group.replied === true;
  }
  if (queue !== "build") {
    return () => true;
  }
  const held = heldByFlight(groups);
  return (group) => group.status !== "Todo" || (!gated && (!held || waited(group)));
}

// Why the build queue's Todo roots wait: the first root in flight, its
// branch, and why that root itself waits, with any other root in flight named.
export function inFlightReason(groups) {
  const [first, ...rest] = inFlightRoots(groups);
  const root = `#${first.rootIssueNumber}`;
  const others = rest.length > 0 ? ` (${rest.map(({ rootIssueNumber }) => `#${rootIssueNumber}`).join(", ")} too)` : "";
  const why = first.reasons.join("; ") || `the classifier reads it as ${first.kind}`;
  return `Todo roots wait while ${root} is in flight on ${first.inFlight} with no pull request${others}. ${root} waits because ${why}`;
}

// `withheld` says why the build queue held its Todo roots back, or is "".
function idleReason(queue, groups, missingEvidence, withheld) {
  if (groups.length === 0 && missingEvidence.length > 0) {
    return `held: the queue cannot be classified: ${missingEvidence.join("; ")}`;
  }
  return withheld || `no root waits for the ${queue} queue`;
}

// Why the build queue held back the Todo roots in `mine`: a root in flight,
// the merge gate (`mergeWait`), or both, in that order. "" when neither did.
function withheldReason(mine, groups, mergeWait) {
  if (!mine.some((group) => group.status === "Todo")) {
    return "";
  }
  const inFlight = heldByFlight(groups) ? inFlightReason(groups) : "";
  return [inFlight, mergeWait].filter(Boolean).join(" ");
}

// Git checks a branch out in one worktree at a time, and a step switches to
// the root's delivery branch. A root whose branch another worktree holds
// belongs to the run there until its close lets the branch go.
export const holderOf = (held, group) =>
  [...held].find(([branch]) => branch.startsWith(`codex/${group.rootIssueNumber}-`));

// Why a queue was sent the root: the refine queue's reason to refine a held
// root one step ahead (queue.mjs aheadOf), or what holds or ranks it.
export const whyOf = (group) => group.ahead || group.reasons.join("; ") || group.status;

// The root this queue takes next, or why it takes none. `queue` is the
// summarized classification (queue.mjs), `readiness` a Map from issue number
// to ready.mjs's verdict, and `held` a Map from each branch another worktree
// has checked out to that worktree's path. `wait` is the queue's gate reason
// when its gate is shut, and "" otherwise: mergeGate's for the build queue,
// which then holds its Todo roots back, and refineGate's for the refine
// queue, which then refines only what a root in flight waits for.
export function pickRoot(queue, { groups, missingEvidence }, readiness, held = new Map(), wait = "") {
  ownersOf(queue);
  const mine = groups.filter((group) => queueOf(group, readyOf(readiness, group)) === queue);
  const allowed = mine.filter(startable(queue, groups, wait !== ""));
  const free = allowed.filter((group) => !holderOf(held, group));
  const waited = waitedFor(groups);
  const rank = (group) => RANK[queue](group, waited);
  const [first] = [...free].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
  if (first) {
    const why = readiness.get(first.rootIssueNumber)?.reason ?? whyOf(first);
    return { issue: first.rootIssueNumber, reason: why };
  }
  const taken = allowed.find((group) => holderOf(held, group));
  if (taken) {
    const [branch, path] = holderOf(held, taken);
    return {
      issue: null,
      reason: `#${taken.rootIssueNumber}'s branch ${branch} is checked out in ${path} until the run there closes or that worktree is removed`,
    };
  }
  const withheld = queue === "build" ? withheldReason(mine, groups, wait) : wait;
  const idle = { issue: null, reason: idleReason(queue, groups, missingEvidence, withheld) };
  // `waiting` counts the Todo roots the build queue held back behind a root
  // in flight, so idle.mjs can tell such a tick from one with nothing to do.
  // The merge gate alone sets none: it opens when the merge queue merges a
  // root, which takes hours on an ordinary day.
  const behind = queue === "build" && withheld !== "" && heldByFlight(groups);
  if (!behind) {
    return idle;
  }
  // `holding` is the first root in flight as the alert tells it (idle.mjs
  // alertText): its issue, title, branch and newest park, and the other
  // roots in flight.
  const [holder, ...others] = inFlightRoots(groups);
  const holding = {
    issue: holder.rootIssueNumber,
    title: holder.title ?? "",
    branch: holder.inFlight,
    park: holder.park ?? null,
    others: others.map(({ rootIssueNumber }) => rootIssueNumber),
  };
  return { ...idle, waiting: mine.filter((group) => group.status === "Todo").length, holding };
}

// The roots waiting for the refine and build queues to start them. `build`
// counts the Todo roots the build queue can take, one whose own branch
// already has work on it included, and `refine` the Backlog roots and failing
// Todo bodies the refine queue can take. In Progress work is under way, not
// waiting, so neither counts it. `todo` and `backlog` count every open root
// in that Project status, held ones too, so a reason can show the difference.
// ASSUMPTION: the queues take roots, so a sub-issue counts only as part of
// its root, never on its own.
export function waitingRoots({ groups }) {
  const takes = (queue) => groups.filter((group) => group.status !== "In Progress" && queueOf(group) === queue).length;
  // A follow-up is no root a queue takes (queueOf), so it is no Todo or Backlog root either.
  const inStatus = (status) => groups.filter((group) => group.kind !== "complete" && !group.followUp && group.projectStatus === status).length;
  const answering = groups.filter((group) => group.kind !== "complete" && group.awaitingAnswers === true).length;
  return { build: takes("build"), refine: takes("refine"), todo: inStatus("Todo"), backlog: inStatus("Backlog"), answering };
}

// A refined body pays off only once the build queue reaches its root, and one
// refined long before goes stale and is refined again: #491 was refined four
// times in November 2026 while Todo held 29 roots. So the refine queue takes
// no root, a failing Todo body included, while `limit` Todo roots or more are
// ready for the build queue. A held Todo root does not count: a gate on held
// roots could stay shut for good, with the mending that frees them behind it.
// A spec parked on the owner's questions is refined work waiting too, so it
// counts: without it, each refine run could put another round of questions
// to the owner however many already wait. While the gate is shut the queue
// still refines what a root in flight waits for (startable), since the
// Todo roots it counts may all be waiting behind that root.
// Returns why the queue waits, or "" when it may pick.
export function refineGate(classified, limit) {
  const { build, todo, answering } = waitingRoots(classified);
  if (build + answering < limit) {
    return "";
  }
  return (
    `Todo roots ready for the build queue: ${build} of ${todo} in Todo (${todo - build} held or failing refinement), ` +
    `and ${answering} waiting for the owner's answers to their spec questions, at or above todo_limit ${limit}; ` +
    `refinement waits until fewer are ready`
  );
}

// The merge queue takes one root at a time, and on CardCleaner it took one to
// six hours to review, fix and merge each, while the build queue opened a
// draft pull request about every hour. By 2026-12-05 18 drafts waited for the
// merge queue, the oldest two days old, each going stale as main moved under
// it. So the build queue starts no Todo root while `limit` roots or more wait
// for the merge queue. It still resumes In Progress work and a Todo root held
// only by its own branch, so a root it started always reaches its pull
// request. A held root waits for the owner or another issue rather than for
// the merge queue, so it does not count. `readiness` is pickRoot's.
// Returns why the build queue's Todo roots wait, or "" when they may start.
export function mergeGate(classified, readiness, limit) {
  const merging = classified.groups.filter((group) => queueOf(group, readyOf(readiness, group)) === "merge").length;
  if (merging < limit) {
    return "";
  }
  return (
    `Todo roots wait while ${merging} roots with an open pull request wait for the merge queue, ` +
    `at or above merge_limit ${limit}; the build queue starts new work once fewer do`
  );
}

// pbi-discovery-queue files what it decides into Backlog, where it waits for
// the refine queue and then the build queue. Undecided records wait safely in
// their comments, so the discovery queue decides none while `limit` roots or
// more already wait for those two queues. Held roots wait on the owner or a
// blocker rather than on a queue, so they do not count.
export function discoveryGate(classified, limit) {
  const { build, refine, todo, backlog } = waitingRoots(classified);
  const ready = build + refine;
  if (ready < limit) {
    return "";
  }
  return (
    `Roots waiting for the refine or build queue: ${ready} (${refine} for refinement, ${build} for build; ` +
    `held ones left out of ${backlog} in Backlog and ${todo} in Todo), at or above waiting_limit ${limit}; ` +
    `discoveries wait in their comments until fewer do`
  );
}

function stepsOn(history, issue) {
  return history.filter((entry) => entry.issue === issue);
}

function park(issue, blocked, unblocksWhen) {
  return { action: "park", issue, blocked, unblocks_when: unblocksWhen };
}

// `at` is where the root is now, in queueOf's terms, or "missing" when the
// Project has no such root, so the step's output says where the root went.
function stop(issue, reason, at) {
  return { action: "stop", issue, reason, at };
}

// refine-backlog-item refines a root in one pass. A root still waiting for
// refinement after a pass in this run would be refined forever.
function refineRoot(group, history) {
  const issue = group.rootIssueNumber;
  const why = whyOf(group);
  const refined = stepsOn(history, issue).some((entry) => entry.owner === "refine" && entry.outcome === "advanced");
  if (!refined) {
    return { action: "refine", issue, reason: why };
  }
  return park(
    issue,
    `Refinement already ran on #${issue} in this run, but the issue still does not pass the refinement check: ${why}.`,
    "Someone fixes the issue so it passes refinement.",
  );
}

// next-ticket stops on a plan it cannot carry out: a missing step plan, or a
// plan defect (a plan that leaves out files its change touches, or a check
// that cannot run before the pull request exists). refine corrects only that
// part, whatever the root's Status. A second plan stop in one run means the
// correction did not hold, so the root parks.
const PLAN_STOPS = new Set(["step-plan-missing", "plan-defect"]);

function planRepair(queue, issue, history) {
  const mine = stepsOn(history, issue);
  const last = mine.at(-1);
  if (!PLAN_STOPS.has(last?.outcome)) {
    return null;
  }
  const what = last.outcome === "step-plan-missing" ? "a step plan is missing" : oneLine(last.blocked, "a plan is wrong");
  if (mine.filter((entry) => PLAN_STOPS.has(entry.outcome)).length >= 2) {
    return park(
      issue,
      `Implementing #${issue} stopped on its plan again after refinement had already corrected it once in this run: ${what}`,
      "Someone corrects the plan on the issue.",
    );
  }
  if (!ownersOf(queue).includes("refine")) {
    return park(
      issue,
      `#${issue}'s plan needs correcting, and the ${queue} queue cannot re-plan an issue: ${what}`,
      "Someone corrects the plan on the issue.",
    );
  }
  const reason =
    last.outcome === "step-plan-missing"
      ? "next-ticket stopped with step-plan-missing; write only the missing step plans"
      : `next-ticket stopped with plan-defect; correct only what this names: ${last.blocked}`;
  return { action: "refine", issue, reason };
}

// A pushed handoff that names the branch tip but fails the post-push proof
// against the issue as it reads now (handoff.mjs): refinement changed the
// issue after implementation wrote it. The draft-PR stage would only refuse
// it, and only implementation rebuilds a handoff, so the root goes there with
// what the proof reported. A rebuild that still fails would repeat, so the
// root parks once implementation has advanced and the handoff is still stale.
const REMAINDER_SHOWN = 8;

function staleHandoff(issue, verdict, history) {
  if (verdict?.stale !== true) {
    return null;
  }
  const shown = verdict.remainder.slice(0, REMAINDER_SHOWN).map((line) => oneLine(line));
  const more = verdict.remainder.length - shown.length;
  const reported = `${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
  const last = stepsOn(history, issue).at(-1);
  if (last?.owner === "next-ticket" && last.outcome === "advanced") {
    return park(
      issue,
      `Implementation rebuilt the handoff for #${issue} in this run, and it still does not match the issue: ${reported}`,
      "Someone compares the issue's planned acceptance matrix with the newest implementation handoff comment, and fixes whichever is wrong.",
    );
  }
  return {
    action: "next-ticket",
    issue,
    reason: "the pushed handoff no longer matches the issue",
    note:
      `The pushed implementation handoff (handoff comment ${verdict.handoff} names the branch tip ${verdict.tip.slice(0, 8)}) ` +
      `no longer matches the issue as it reads now, so the draft-PR stage would refuse it. The post-push proof reports: ${reported}. ` +
      "Rebuild the handoff for this head from the issue's current planned acceptance matrix. It is stale, not live.",
  };
}

function leftReason(issue, at, group) {
  if (at === "done") {
    return `#${issue} is complete`;
  }
  if (at === "held") {
    return `#${issue} is held: ${group.reasons.join("; ")}`;
  }
  if (at === "none") {
    return `#${issue} has status ${group.status}, which no queue takes`;
  }
  return `#${issue} moved to the ${at} queue`;
}

// The resolver's choice for a root a stage could not move (resolve.mjs). Only
// refinement and a Todo root's implementation start without assess; every
// other stage needs the pull request and branch that assess reads, so assess
// is told which stage the resolver chose.
// A spec root in the build queue (the test-first or the plain build) has no
// pull request yet, and its build reads nothing assess would, so it starts
// directly too.
function rerouted(issue, { status, build }, queue, { owner, note, reason }) {
  const starts = status === "Todo" || (queue === "build" && specBuild(build));
  const direct = owner === "refine" || (owner === "next-ticket" && starts);
  const action = direct ? owner : "assess";
  const choose = direct ? "" : ` The workflow chose ${stageName(owner)} (${owner}) for this step.`;
  const sent = `the workflow sent it back to ${stageName(owner)}: ${reason}`;
  // `chose` is the same choice for the scripted assess (assess.mjs), which
  // reads no note.
  return { action, issue, reason: sent, note: `${note}${choose}`, chose: direct ? "" : owner };
}

// One step of a queue on the root it holds. The step runs while the root
// stays in this queue; once it moves on, is held (a park is a hold) or is
// complete, the run stops and the queue that owns it now picks it up.
// `reroute` is the resolver's pending choice for the root, or null; it wins
// over the checks that would park the root again for the same stop.
// `handoffOf` reads the root's handoff verdict (handoff.mjs readHandoff); it
// is called only where assess would otherwise run, so no other route reads
// GitHub for it.
export function routeRoot(queue, { groups, missingEvidence }, readiness, history, issue, reroute = null, handoffOf = () => null) {
  ownersOf(queue);
  const group = groups.find((candidate) => candidate.rootIssueNumber === issue);
  if (!group) {
    const unread = missingEvidence.length > 0 ? `: ${missingEvidence.join("; ")}` : "";
    return stop(issue, `#${issue} is not a root in the queue${unread}`, "missing");
  }
  const verdict = readiness.get(issue);
  const at = queueOf(group, verdict?.ready === true);
  if (at !== queue) {
    return stop(issue, leftReason(issue, at, group), at);
  }
  if (reroute) {
    return rerouted(issue, group, queue, reroute);
  }
  if (queue === "refine") {
    return refineRoot(group, history);
  }
  // A spec root's build, test first (tdd.mjs) or plain (plain.mjs), resumes
  // from its own branch and ends at the draft pull request, so in the build
  // queue it always runs next. It has no handoff by design, which assess
  // would read as unimplemented.
  if (queue === "build" && specBuild(group.build)) {
    const how = group.build === "tdd" ? "a spec built test first" : "a spec built by the plain build";
    // A Todo root held only by its own branch has no decision status.
    const at = unfinishedTodo(group) ? "Todo, with its branch already pushed" : group.status;
    return { action: "next-ticket", issue, reason: `${at}, ${how}` };
  }
  const replan = planRepair(queue, issue, history);
  if (replan) {
    return replan;
  }
  if (group.status === "Todo") {
    return { action: "next-ticket", issue, reason: "Todo" };
  }
  if (unfinishedTodo(group)) {
    return { action: "next-ticket", issue, reason: `Todo, with work already pushed: ${group.reasons.join("; ")}` };
  }
  return staleHandoff(issue, handoffOf(), history) ?? { action: "assess", issue, reason: verdict?.reason ?? "In Progress" };
}

// What the queue says when assess picks an owner outside its list: the facts
// that put the root here and assess's reading disagree, and the resolver
// reads both and picks the stage.
export function misfit(queue, issue, owner, reason) {
  return {
    blocked:
      `GitHub's state puts #${issue} in the ${queue} queue, but the stage that chooses the next step ` +
      `picked ${stageName(owner)}, which the ${queue} queue never runs. Its reason: ${reason}`,
    unblocks_when:
      "Someone checks the pull request, its review and its open review threads, and settles which reading is right.",
  };
}

// What the queue says when assess picks implementation for a spec root that
// already has its pull request: the spec build ended at that pull request, and
// it has no handoff by design, so "no pushed handoff" is no reason to rebuild.
export function builtSpec(issue, pullRequest) {
  return {
    blocked:
      `#${issue} is a spec built from its branch, and its pull request #${pullRequest} is open, so implementation does not ` +
      "run again. A spec issue is on the ordinary path and never has an implementation handoff.",
    unblocks_when: "The code review, its fix, a failed-check repair or the merge stage takes the pull request on.",
  };
}

// What the queue says when assess picks a second review. The resolver sends
// the root to the review fix or the merge stage instead.
export function secondReview(issue, pullRequest) {
  return {
    blocked:
      `#${issue}'s pull request #${pullRequest} already has its one review-pr review, so the workflow runs no ` +
      "second one. A head that moved after it needs fresh checks, never a fresh review.",
    unblocks_when: "The review fix stage handles the open review threads, or the merge stage runs once none is open.",
  };
}

// The same stage advancing the same root twice in a row moved nothing the
// queue can see, so a third run would only repeat it. A step that ran with a
// note (the resolver's fix or the owner's answer) was a new attempt, not a
// repeat: the next route judges from GitHub whether it landed.
function repeated(step, previous) {
  return (
    previous !== undefined &&
    !step.note &&
    step.outcome === "advanced" &&
    previous.outcome === "advanced" &&
    previous.issue === step.issue &&
    previous.owner === step.owner
  );
}

// park.mjs takes each reason as one nonblank line; a stage's prose may span several or be empty.
export function oneLine(text, fallback = "") {
  return (
    String(text ?? "")
      .replace(/\s+/gu, " ")
      .trim() || fallback
  );
}

// A message the owner reads in Archon keeps its paragraphs: each line is
// trimmed and squeezed, and blank lines between paragraphs collapse to one.
// Only the park comment on the issue needs one line, and waitingPark makes it.
export function paragraphs(text, fallback = "") {
  const lines = String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim());
  return (
    lines
      .join("\n")
      .replace(/\n{3,}/gu, "\n\n")
      .trim() || fallback
  );
}

// `kept` is the commit that saved what the stage left uncommitted and the
// kept/ branch that holds it (kept.mjs), or null. Leftovers park the root
// whatever the stage reported: only a person can tell work from debris.
export function settle(step, history, kept = null) {
  const stage = openingStageName(step.owner);
  if (kept) {
    const left =
      `${stage} stopped on #${step.issue} and left changes it had not committed. ` +
      `The workflow saved them as commit ${kept.sha.slice(0, 7)} on branch ${kept.branch}.`;
    const reason = step.outcome === "blocked" ? ` The stage reported: ${oneLine(step.blocked, "")}` : "";
    return {
      park: true,
      blocked: `${left}${reason}`,
      unblocks_when: "Someone reads that commit and decides what to keep.",
    };
  }
  if (step.outcome === "blocked") {
    return {
      park: true,
      blocked: oneLine(step.blocked, `${stage} stopped on #${step.issue} without saying why.`),
      unblocks_when: oneLine(step.unblocks_when, "Someone reads the run's log to find what stopped the stage, and clears it."),
    };
  }
  if (repeated(step, history.at(-1))) {
    return {
      park: true,
      blocked:
        `${stage} ran twice in a row on #${step.issue} and reported progress both times, ` +
        "but GitHub shows the issue still waiting for the same stage, so a third run would only repeat the work.",
      unblocks_when: "Someone reads the two runs' logs to see why the progress does not show on GitHub, and fixes that.",
    };
  }
  return { park: false };
}

// A run that ended still holding its root, out of steps or on a failed one,
// could not finish it, and the next run would start the same way. `last` is
// the fresh route after the loop; `steps` counts the finished steps and `max`
// is the queue's step limit. A failed step records nothing, so fewer finished
// steps than the limit means the run ended on a failure. `failed` is that
// step and Archon's error for it (limit.mjs failedStep), or null when the
// run's log names none; the hold then says the step and the error first,
// and `named` tells close that the hold needs no pointer to the log.
export function capped(queue, last, steps, max, failed = null) {
  if (last.action === "stop") {
    return { park: false };
  }
  const waits = `the issue still waits for ${stageName(last.action)}${last.reason ? ` (${last.reason})` : ""}.`;
  if (steps < max && failed?.node) {
    const error = failed.error || "Archon recorded no error for it";
    return {
      park: true,
      named: true,
      blocked:
        `Step ${failed.node} of the ${queue} queue's run failed on #${last.issue}: ${error}. ` +
        `The run had finished ${steps} steps, and ${waits}`,
      unblocks_when: `Someone fixes what made ${failed.node} fail.`,
    };
  }
  if (steps < max) {
    return {
      park: true,
      blocked: `A step of the ${queue} queue's run failed on #${last.issue} after ${steps} finished steps, and ${waits}`,
      unblocks_when: "Someone reads the run's log to find the step that failed and why, and fixes that.",
    };
  }
  return {
    park: true,
    blocked: `The ${queue} queue's run used all ${steps} of its steps on #${last.issue}, and ${waits}`,
    unblocks_when: "Someone reads the run's log to see why the steps did not finish the issue.",
  };
}
