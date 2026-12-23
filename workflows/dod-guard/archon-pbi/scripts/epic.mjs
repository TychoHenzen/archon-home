// An issue labelled Effort 13 is more than one pull request can deliver, and
// dod-guard's "Effort 13 and splitting" rule keeps it out of Todo until it is
// split. Only the plan flow's refinement followed that rule, in prose. The
// spec flow's refinement copied that skill's label rules and not this one, and
// nothing checked effort on the way to Todo, so on 2026-12-05 the build queue
// started write-off #60, Milestone 4, as one build of seven examples, with
// #61 and #63 queued behind it. The queues now read the label themselves and
// send every such root back to refinement, which splits it, whatever the flow.
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";
import { splitDelivered, unfinishedSplit } from "./split-state.mjs";

export { SPLIT, wasSplit } from "./split-state.mjs";

export const EPIC_LABEL = "Effort 13 - Epic";

// The kinds a root keeps: a done root stays done, and a held root is waiting
// for something else, such as the replacement roots that split it.
const SETTLED = new Set(["complete", "hold"]);
// The kinds whose split nothing has to finish: the root is delivered, or it is
// being built, and slices-file.mjs splits no root whose build has started.
const BUILDING = new Set(["complete", "in-progress"]);

// gh for the one search below, asked again after a failure that passes on its
// own (gh-read.mjs): every snapshot runs it, so one TLS timeout here failed a
// whole queue run. `seams` are the tests'.
export const epicGh = (seams = {}) =>
  ghCalls({ ...seams, failure: (args, said) => `gh could not list the ${EPIC_LABEL} issues: ${said}` });

// The numbers of the repository's open epics. dod-guard's snapshot carries no
// labels, so the queue reads them with one search of its own.
export function readEpics(repository, run = epicGh()) {
  const args = ["issue", "list", "--repo", repository, "--state", "open", "--label", EPIC_LABEL];
  const listed = JSON.parse(run([...args, "--limit", "500", "--json", "number"]));
  return listed.map(({ number }) => number);
}

// One classifier group, sent to refinement when its root is an open epic, a
// split root whose split has to be finished (unfinishedSplit), or a split root
// whose replacements are all closed, which refine-spec closes.
// `split` holds the root's comments and the snapshot's issue states.
// ASSUMPTION: an epic that already has an open pull request was built whole
// before this check existed; the merge queue finishes it rather than refinement
// splitting a delivery that is already under review.
export function epicGroup(group, epics = [], split = {}) {
  if (splitDelivered(group, split)) {
    const number = group.rootIssueNumber;
    const reason = `issue #${number} was split, and every issue that replaced it is closed, so refinement closes it`;
    return { ...group, kind: "needs-refinement", reasons: [reason] };
  }
  const unfinished = BUILDING.has(group.kind) || group.openPullRequest ? "" : unfinishedSplit(group, split);
  if (unfinished !== "") {
    return { ...group, kind: "needs-refinement", reasons: [unfinished] };
  }
  const epic = epics.includes(group.rootIssueNumber);
  if (!epic || SETTLED.has(group.kind) || group.openPullRequest) {
    return group;
  }
  const number = group.rootIssueNumber;
  const reason =
    `issue #${number} is labelled ${EPIC_LABEL}, more than one pull request can deliver, ` +
    "so refinement splits it into issues that each fit one before any of it is built";
  return { ...group, kind: "needs-refinement", reasons: [...group.reasons, reason] };
}
