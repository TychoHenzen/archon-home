// An issue labelled Effort 13 is more than one pull request can deliver, and
// dod-guard's "Effort 13 and splitting" rule keeps it out of Todo until it is
// split. Only the plan flow's refinement followed that rule, in prose. The
// spec flow's refinement copied that skill's label rules and not this one, and
// nothing checked effort on the way to Todo, so on 2026-12-05 the build queue
// started write-off #60, Milestone 4, as one build of seven examples, with
// #61 and #63 queued behind it. The queues now read the label themselves and
// send every such root back to refinement, which splits it, whatever the flow.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

export const EPIC_LABEL = "Effort 13 - Epic";

// The comment refine-spec posts on an epic once it has split it (commands/
// refine-spec.md, "An issue too big for one pull request"). The new issues
// carry the epic's examples and each is refined on its own, so the gate
// step neither moves the epic nor asks the owner about it.
export const SPLIT = Object.freeze({ heading: "## Split into separate issues", marker: "<!-- pbi-split -->" });

export const wasSplit = (comments) => trustedRecords(comments, SPLIT).length > 0;

// The kinds a root keeps: a done root stays done, and a held root is waiting
// for something else, such as the replacement roots that split it.
const SETTLED = new Set(["complete", "hold"]);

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

const SUPERSEDED = /^issue #(\d+) is superseded by #(\d+)$/u;

// Whether a split root is ready to close: it carries refine-spec's split
// comment, and the classifier holds it only because the issues that replaced
// it name it in their supersedes records, every one of them now closed.
// dod-guard reads those records from closed issues too, so it holds a split
// root for good, and its closure plan closes no issue that several
// replacements name (TychoHenzen/dod-guard#1368). refine-spec closes a split
// root once every issue its comment lists is closed, but a held root never
// reached refine-spec. write-off #60 to #63 were each held that way, and every
// issue blocked by one of them would have waited for good. `states` maps an
// issue number to the snapshot's "open" or "closed"; a replacement the
// snapshot lacks counts as open. The root must be open too: the classifier
// still holds a closed root (write-off #64 was held after it closed), and a
// closed epic sent to refinement would take a refine-spec session on every
// refine run.
export function splitDelivered(group, { comments = [], states = new Map() } = {}) {
  const open = states.get(group.rootIssueNumber) === "open";
  if (!open || group.kind !== "hold" || group.reasons.length === 0 || !wasSplit(comments)) {
    return false;
  }
  return group.reasons.every((reason) => {
    const match = SUPERSEDED.exec(reason);
    return match !== null && Number(match[1]) === group.rootIssueNumber && states.get(Number(match[2])) === "closed";
  });
}

// One classifier group, sent to refinement when its root is an open epic, or
// a split root whose replacements are all closed, which refine-spec closes.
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
