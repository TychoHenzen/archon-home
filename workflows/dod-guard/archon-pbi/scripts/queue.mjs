// What a queue reads before it decides: the Project snapshot dod-guard's
// closure script takes, the classifier's groups, and each In Progress root's
// merge readiness. route.mjs decides from what this returns, and runs.mjs
// says whether another run of the same queue is working.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { lineup } from "./ahead.mjs";
import { GITHUB, takeSnapshot } from "./closure-run.mjs";
import { inTime } from "./deadline.mjs";
import { discoveryFiled } from "./discoveries.mjs";
import { epicGroup } from "./epic.mjs";
import { asksOwner, awaitedBy, flightFacts, inFlightBranch, ownBranch, waitsElsewhere } from "./in-flight.mjs";
import { readiness } from "./ready.mjs";
import { policyCandidate } from "./policy-pull.mjs";
import { planOfPark } from "./reask.mjs";
import { replyGroup } from "./reply.mjs";
import { followUpOf } from "./result-follow-up.mjs";
import { buildOf, flowOf, isSpecQuestion, rootFlow, specGroup } from "./spec.mjs";
import { unreleased } from "./slices-text.mjs";
import { detachDelivered, leftOut } from "./split.mjs";
import { TEST_FIRST } from "./tdd.mjs";

const { classifyQueue } = await importDodGuard("lib", "queue-classifier.mjs");
const { localDate } = await importDodGuard("lib", "friction-log.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { structuredMarkers } = await importDodGuard("skills", "complete-pr", "scripts", "lib", "ordinary-evidence.mjs");

// The merge queue alone applies the closure plan: it closes delivered issues
// and sets them Done, even ones merged by hand, so only one queue ever writes
// it. The other queues read the same snapshot and leave it alone, and so does
// a run told not to write (`apply` false). It throws BudgetShort when GitHub's
// API budget is too low to take it (gh-budget.mjs).
export function snapshot(options) {
  return withinBudget(() => takeSnapshot(options));
}

// Whether the root's own unfinished branch is all that holds it. The
// classifier stops at that branch and never reads the root's blockers or its
// refinement, so the root is classified again without the branch and read
// the way every other group is (`summarize`): it must then be eligible. The
// raw classifier faults every spec body for the plan records it never has,
// so only specGroup can find a spec root eligible. Write-off #65 was held on
// 2026-12-03 because this check read the raw classifier: its build stopped,
// refinement moved it back to Todo, and every Todo root waited behind it.
function onlyItsBranch(taken, today, number, summarize) {
  const without = { ...taken, branches: taken.branches.filter((branch) => !ownBranch(number)(branch)) };
  const group = classifyQueue(without, { today }).groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
  return group !== undefined && summarize(group).kind === "eligible";
}

// Whether submit-draft-pr and complete-pr will treat the root as structured:
// step-plan records in its body, or a step plan or handoff comment by anyone
// (dod-guard's own test, so the build the queue picks and the path those
// skills take never disagree). A root with sub-issues counts too, by the
// classifier's own `hasChildren`, because complete-pr's ordinary path
// delivers one issue with no children and would refuse a spec build's pull
// request for it.
function structuredRoot(root) {
  const issue = root?.issue ?? {};
  return (
    root?.hasChildren === true ||
    structuredMarkers({ issueNumber: root?.issueNumber, issue, comments: issue.comments ?? [] }).length > 0
  );
}

// Whether the root is parked on the owner's spec questions, asked through
// Archon or on the issue itself (reask.mjs reads both parks the same way).
function awaitingAnswers(root) {
  return parkedRecords(root?.issue?.comments ?? []).some((park) => {
    const plan = planOfPark(park);
    return plan.act === "ask" && isSpecQuestion(plan.question);
  });
}

// A slice of a split that has not finished (slices-file.mjs), held whatever its
// links say: its siblings may be missing, and its original may yet be built
// whole. Finishing the split takes the mark off, and clearing it closes the slice.
function sliceGroup(group, body) {
  const mark = group.kind === "complete" ? null : unreleased(body);
  if (mark === null) {
    return group;
  }
  const reason = `issue #${group.rootIssueNumber} is part of a split of #${mark.of} that has not finished`;
  return { ...group, kind: "hold", reasons: [reason] };
}

// One classifier group cut to what route.mjs reads, all but `unfinishedTodo`
// and `inFlight`.
// `status` is the decision's, which a held root has none of; `projectStatus`
// is the root's Status field on the Project, which every root has. With
// `flow` "spec", a spec body that lacks only the step-plan records is no
// refinement fault (spec.mjs specGroup).
function summarizer({ flow, repository, epics, states }) {
  const spec = flowOf(flow) === "spec";
  const profiled = TEST_FIRST.has(repository);
  return ({ rootIssueNumber, order, decision, records }) => {
    const root = (records ?? []).find(({ issueNumber }) => issueNumber === rootIssueNumber);
    const structured = structuredRoot(root);
    const group = {
      rootIssueNumber,
      order,
      kind: decision.kind,
      status: decision.status ?? null,
      projectStatus: root?.projectStatus ?? null,
      reasons: decision.reasons,
      unfinishedBranch: decision.unfinishedBranch === true,
      openPullRequest: decision.openPullRequest === true,
      // The issue decides the build, not the flow (spec.mjs buildOf): a
      // root refined on the plan path keeps its step plans after a binding
      // moves to the spec flow, and a root the render gate held takes the
      // plain build.
      build: buildOf({ body: root?.issue?.body, structured, profiled, comments: root?.issue?.comments }),
      // The flow this root's refinement takes (spec.mjs rootFlow).
      flow: rootFlow(flow, structured),
      awaitingAnswers: awaitingAnswers(root),
      // Whether pbi-discovery-queue filed the root, by the marker it leaves
      // (discoveries.mjs discoveryFiled); the build queue takes it last.
      discovered: discoveryFiled(root?.issue?.body),
      // What the root says when it is a follow-up, an issue that holds one
      // result only a merged fix can show (result-follow-up.mjs). No refine,
      // build or merge queue takes it; pbi-follow-up-queue checks it.
      followUp: followUpOf(root?.issue?.body),
    };
    const split = { comments: root?.issue?.comments ?? [], states };
    const read = epicGroup(spec ? specGroup(group, root?.issue, structured) : group, epics, split);
    return sliceGroup(read, root?.issue?.body);
  };
}

// Why the refine queue may take a held Backlog root, or "" when it may not:
// every blocker that holds it is next to build (ahead.mjs nextToBuild), and
// once those blockers are set aside the root reads as one the refine queue
// takes. `freed` is the classification with those blockers set aside, the
// way onlyItsBranch sets a branch aside, so any other hold (a park, a
// supersedes record, a branch) still holds the root. A Todo root never
// reads `freed`: it is refined already, and its blockers decide its build.
function aheadOf(group, members, line, freed, summarize) {
  if (group.kind !== "hold" || group.projectStatus !== "Backlog") {
    return "";
  }
  const unblocked = freed().get(group.rootIssueNumber);
  const kind = unblocked === undefined ? null : summarize(unblocked).kind;
  if (kind !== "eligible" && kind !== "needs-refinement") {
    return "";
  }
  const own = new Set(members);
  const waits = [
    ...new Set(
      members
        .flatMap((member) => line.openBlockers(member))
        .filter((blocker) => !own.has(blocker.number))
        .map(({ number }) => `#${number}`),
    ),
  ];
  if (waits.length === 0) {
    return "";
  }
  return (
    `#${group.rootIssueNumber} waits only for ${waits.join(", ")}, which the build queue can take next, ` +
    "so it is refined now, one step ahead of the build"
  );
}

// The classifier's groups, cut to what route.mjs reads. `unfinishedTodo`
// marks a Todo root that nothing but its own unfinished branch holds,
// `inFlight` names the branch of a root in flight, or is "", `asking`
// says whether only a person ends a root in flight's wait (asksOwner),
// `externalWait` marks an explicit wait on another repository, `title` and
// `park` are what the queue alert says of a root in flight (flightFacts), and
// `awaits` lists the issues a root in flight waits for (route.mjs). `members` lists
// the group's issues, its root first. `ahead` says why the refine queue may
// take a held Backlog root (aheadOf), or is "". `leftOut` lists the open
// sub-issues of a held group that have an open pull request of their own
// (split.mjs), which route-next.mjs says when a queue takes nothing. A
// sub-issue that delivers on its own under an In Progress parent is cut from
// the parent first (split.mjs detachDelivered), so it is a root of its own.
// `repository` decides whether a spec is built test first or plain; a
// caller that leaves it out reads every spec as plain. The input's `epics`
// lists the open issues labelled Effort 13, which go to refinement
// (epic.mjs epicGroup); a snapshot taken before that list existed has none.
export function classify(input, { flow = "plan", repository = "" } = {}) {
  const taken = detachDelivered({ items: [], issues: [], pullRequests: [], branches: [], ...input });
  const today = taken.today ?? localDate(new Date());
  const { groups, missingEvidence } = classifyQueue(taken, { today });
  const states = new Map(taken.issues.map(({ number, state }) => [number, String(state ?? "").toLowerCase()]));
  const summarize = summarizer({ flow, repository, epics: taken.epics ?? [], states });
  const line = lineup(taken);
  let unblocked = null;
  const freed = () => {
    if (unblocked === null) {
      const issues = taken.issues.map((found) =>
        Array.isArray(found.blockedBy)
          ? { ...found, blockedBy: found.blockedBy.filter((blocker) => !line.nextToBuild(blocker)) }
          : found,
      );
      unblocked = new Map(
        classifyQueue({ ...taken, issues }, { today }).groups.map((found) => [found.rootIssueNumber, found]),
      );
    }
    return unblocked;
  };
  return {
    groups: groups.map((found) => {
      const root = (found.records ?? []).find(({ issueNumber }) => issueNumber === found.rootIssueNumber);
      const group = summarize(found);
      const todo = group.unfinishedBranch && group.projectStatus === "Todo";
      const closed = String(root?.issue?.state ?? "").toLowerCase() === "closed";
      const inFlight = inFlightBranch(group, taken.branches, closed);
      const others = (found.records ?? []).map(({ issueNumber }) => issueNumber);
      const members = [found.rootIssueNumber, ...others.filter((number) => number !== found.rootIssueNumber)];
      const policy = group.kind === "in-progress" ? policyCandidate(taken, found.rootIssueNumber) : null;
      // The owner's replies are applied last, to the finished group:
      // onlyItsBranch and aheadOf read the plain summary, so a reply never
      // turns a root's own unfinished branch into a refinement hold, and a
      // build that already started is left alone (reply.mjs replyGroup).
      return {
        ...replyGroup(group, root?.issue?.comments ?? []),
        unfinishedTodo: todo && onlyItsBranch(taken, today, group.rootIssueNumber, summarize),
        inFlight,
        asking: inFlight !== "" && asksOwner(root),
        externalWait: inFlight !== "" && waitsElsewhere(root, taken.repository),
        ...(inFlight ? flightFacts(root) : {}),
        awaits: inFlight ? awaitedBy(root ?? { issueNumber: found.rootIssueNumber }, line, taken.repository) : [],
        members,
        ...(policy ? { policy } : {}),
        ahead: aheadOf(group, members, line, freed, summarize),
        leftOut: group.kind === "hold" ? leftOut(found.records, found.rootIssueNumber) : [],
      };
    }),
    missingEvidence,
    branches: taken.branches,
  };
}

// Merge readiness decides between the build and the merge queue, so only
// In Progress roots need it; `only` limits the reads to one root.
export function readinessOf(classified, readPulls, only = null) {
  const verdicts = new Map();
  for (const group of classified.groups) {
    const wanted = only === null || group.rootIssueNumber === only;
    if (wanted && group.kind === "in-progress") {
      verdicts.set(group.rootIssueNumber, readiness(group.rootIssueNumber, classified.branches, readPulls, group.policy));
    }
  }
  return verdicts;
}

// A pick passes its `deadline` (deadline.mjs), and the read throws OutOfTime
// once it passes; no read of a pull request starts after it either. `reads`
// replaces any of GITHUB's (closure-run.mjs) in a test.
export function readQueue(options, reads = {}) {
  const { repository, only = null, flow = "plan", deadline = null } = options;
  const github = { ...GITHUB, ...reads };
  const read = () => {
    const taken = takeSnapshot(options, github);
    const classified = classify(taken, { flow, repository });
    const pulls = github.pulls(repository);
    const timed = (branch, policyNumber) => {
      inTime(deadline);
      return pulls(branch, policyNumber);
    };
    return { classified, verdicts: readinessOf(classified, timed, only) };
  };
  return withinBudget(read, { limits: github.limits });
}
