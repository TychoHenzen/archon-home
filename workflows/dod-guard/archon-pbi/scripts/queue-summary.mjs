// A classifier group projected to the queue's shared summary.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { discoveryFiled } from "./discoveries.mjs";
import { epicGroup } from "./epic.mjs";
import { planOfPark } from "./reask.mjs";
import { followUpOf } from "./result-follow-up.mjs";
import { buildOf, flowOf, isSpecQuestion, rootFlow, specGroup } from "./spec.mjs";
import { unreleased } from "./slices-text.mjs";
import { TEST_FIRST } from "./tdd.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { structuredMarkers } = await importDodGuard("skills", "complete-pr", "scripts", "lib", "ordinary-evidence.mjs");

// Use complete-pr's own structured markers, including child ownership.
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

// Decision status differs from Project status for held roots.
// Project facts are projected once; classification rules keep their prior order.
function groupFields({ rootIssueNumber, order, decision, root }, { flow, structured, profiled }) {
  return {
    rootIssueNumber,
    order,
    kind: decision.kind,
    status: decision.status ?? null,
    projectStatus: root?.projectStatus ?? null,
    issueState: String(root?.issue?.state ?? "").toLowerCase(),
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
}

export function summarizer({ flow, repository, epics, states }) {
  const spec = flowOf(flow) === "spec";
  const profiled = TEST_FIRST.has(repository);
  return ({ rootIssueNumber, order, decision, records }) => {
    const root = (records ?? []).find(({ issueNumber }) => issueNumber === rootIssueNumber);
    const structured = structuredRoot(root);
    const group = groupFields({ rootIssueNumber, order, decision, root }, { flow, structured, profiled });
    const split = { comments: root?.issue?.comments ?? [], states };
    const read = epicGroup(spec ? specGroup(group, root?.issue, structured) : group, epics, split);
    return sliceGroup(read, root?.issue?.body);
  };
}
