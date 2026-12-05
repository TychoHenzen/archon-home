// An issue labelled Effort 13 is more than one pull request can deliver, and
// dod-guard's "Effort 13 and splitting" rule keeps it out of Todo until it is
// split. Only the plan flow's refinement followed that rule, in prose. The
// spec flow's refinement copied that skill's label rules and not this one, and
// nothing checked effort on the way to Todo, so on 2026-12-05 the build queue
// started write-off #60, Milestone 4, as one build of seven examples, with
// #61 and #63 queued behind it. The queues now read the label themselves and
// send every such root back to refinement, which splits it, whatever the flow.
import { spawnSync } from "node:child_process";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

export const EPIC_LABEL = "Effort 13 - Epic";

// The comment refine-spec posts on an epic once it has split it (commands/
// refine-spec.md, "An issue too big for one pull request"). The new issues
// carry the epic's examples and each goes to the owner on its own, so the
// approval step neither moves the epic nor asks the owner about it.
export const SPLIT = Object.freeze({ heading: "## Split into separate issues", marker: "<!-- pbi-split -->" });

export const wasSplit = (comments) => trustedRecords(comments, SPLIT).length > 0;

// The kinds a root keeps: a done root stays done, and a held root is waiting
// for something else, such as the replacement roots that split it.
const SETTLED = new Set(["complete", "hold"]);

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`gh could not list the ${EPIC_LABEL} issues: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

// The numbers of the repository's open epics. dod-guard's snapshot carries no
// labels, so the queue reads them with one search of its own.
export function readEpics(repository, run = gh) {
  const args = ["issue", "list", "--repo", repository, "--state", "open", "--label", EPIC_LABEL];
  const listed = JSON.parse(run([...args, "--limit", "500", "--json", "number"]));
  return listed.map(({ number }) => number);
}

// One classifier group, sent to refinement when its root is an open epic.
// ASSUMPTION: an epic that already has an open pull request was built whole
// before this check existed; the merge queue finishes it rather than refinement
// splitting a delivery that is already under review.
export function epicGroup(group, epics = []) {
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
