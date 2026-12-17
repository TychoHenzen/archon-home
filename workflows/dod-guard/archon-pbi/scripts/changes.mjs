// What changed since a saved Project snapshot, judged from the watch the change query reads
// (unchanged.mjs). A fire that finds nothing to do used to read the whole Project whenever anything in its
// repository changed, however little: on 2026-12-14 archon-home's build queue averaged 13 GitHub requests
// over 22 idle fires, held by the merge gate each time, and write-off's merge queue 14 over 59, with one
// full read of 45 to 49 requests every two hours for the snapshot's age alone (#168).
//
// A change gives a queue work only through what the classifier reads: an issue's state, body, title,
// comments, sub-issues and blockers, an item's Status, and the open pull requests and branches. So the
// fire reads again the few active issues that changed (details.mjs), applies them to the saved snapshot
// (patch.mjs), and decides on that, which is the classifier's own answer and not a list of the changes that
// matter. It reads the whole Project only when the decision on that snapshot is not idle, or when a change
// is more than a patch expresses: this module names those.

// More active issues than this changed or aged at once, and the read of them is no cheaper than the
// whole Project's conditional reads.
const MAX_CHANGED = 50;

const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const keyOf = ({ project, number }) => `${project}#${number}`;
const cut = ({ pulls, items }) => !Array.isArray(pulls) || !Array.isArray(items);

// ASSUMPTION: no Backlog item gives the build or the merge queue work, so one that joins or leaves the
// active items is no change to them. A Backlog sub-issue linked to a root shows in that root's count of
// sub-issues, and a Backlog item that moves to Todo is a Status change, so neither is missed.
const backlogOnly = (queue, item) => queue !== "refine" && item.status === "Backlog";

// The checks that stop the pick judging an item at a time, each with what it says.
const UNJUDGEABLE = [
  [(saved, now) => !saved || !now, "the saved snapshot has no watch to judge a change by"],
  [(saved, now) => cut(saved) || cut(now), "GitHub lists more open pull requests or active items than one read holds"],
  [(saved, now) => saved.branches !== now.branches, "a branch was made or deleted"],
  [(saved, now) => !sameJson(saved.pulls, now.pulls), "the open pull requests changed"],
];

const unjudgeable = (saved, now) => UNJUDGEABLE.find(([failed]) => failed(saved, now))?.[1] ?? "";

// An item of `these` that `those` lacks and that gives a queue work by joining or leaving.
const absentFrom = (these, those, queue) => {
  const keys = new Set(those.map(keyOf));
  return these.find((item) => !keys.has(keyOf(item)) && !backlogOnly(queue, item));
};

function moved(saved, now, queue) {
  const joined = absentFrom(now.items, saved.items, queue);
  if (joined) {
    return `#${joined.number} joined the active items as ${joined.status}`;
  }
  const left = absentFrom(saved.items, now.items, queue);
  return left ? `#${left.number} left the active items from ${left.status}` : "";
}

// The part of a change to an item that a patch cannot express, or "".
function unpatchable(was, now) {
  if (was.kind !== now.kind || was.state !== now.state) {
    return `#${now.number} was closed, reopened or replaced`;
  }
  return now.kind !== "Issue" && !sameJson(was, now) ? `the pull request item #${now.number} changed` : "";
}

// The items present in both watches, as [saved, now] pairs.
function pairs(saved, now) {
  const before = new Map(saved.items.map((item) => [keyOf(item), item]));
  return now.items.filter((item) => before.has(keyOf(item))).map((item) => [before.get(keyOf(item)), item]);
}

// The active issues to read again, or why there are too many to.
function listed(both, aged) {
  const issues = both.filter(([was, item]) => item.kind === "Issue" && (aged || !sameJson(was, item)));
  if (issues.length > MAX_CHANGED) {
    return { whole: `${issues.length} active issues changed or aged, more than ${MAX_CHANGED}` };
  }
  return { changed: issues.map(([was, item]) => ({ ...item, was })) };
}

// What changed between the saved watch `saved` and the one the fire read, `now`, for `queue`: `{ whole }`
// names why the snapshot cannot be patched and the Project is read again, and `{ changed }` lists the
// active issues to read again and patch. With `aged` every active issue is listed, so an in-place edit
// that no count shows is seen at most MAX_AGE_MS late (unchanged.mjs).
export function diffWatch(saved, now, { queue, aged = false }) {
  const whole = unjudgeable(saved, now) || moved(saved, now, queue);
  if (whole) {
    return { whole };
  }
  const both = pairs(saved, now);
  const unpatched = both.map(([was, item]) => unpatchable(was, item)).find(Boolean);
  return unpatched ? { whole: unpatched } : listed(both, aged);
}
