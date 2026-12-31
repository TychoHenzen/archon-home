// One row per open issue, and pull requests that no issue owns.
import { inFlightRoots, startable } from "./route.mjs";
import { settleWaits } from "./ledger-waits.mjs";
import { rootState } from "./ledger-root-state.mjs";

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

function openPullOf(pullRequests, issue) {
  return pullRequests.find((pull) => pull.state === "open" && pull.head?.ref?.startsWith(`codex/${issue}-`))?.number ?? null;
}

// A Todo root the build queue withholds behind a root in flight
// (route-next.mjs startable): queued while that root moves, and stuck while it
// does not.
function behind(row, blocker, stuck) {
  const detail = stuck
    ? `waits behind #${blocker}'s unfinished branch, and #${blocker} is stuck`
    : `waits for the build queue, after #${blocker}'s unfinished branch`;
  return { ...row, state: stuck ? "stuck" : "queued", detail };
}

const withheld = (row, group, groups) =>
  row.state === "queued" && row.queue === "build" && !startable("build", groups)(group);

function holdBehind(states, groups) {
  const [withholding] = inFlightRoots(groups);
  for (const group of groups) {
    const row = states.get(group.rootIssueNumber);
    if (!withheld(row, group, groups)) {
      continue;
    }
    const blocker = withholding.rootIssueNumber;
    states.set(group.rootIssueNumber, behind(row, blocker, states.get(blocker)?.state === "stuck"));
  }
}

function rootRow(group, state, { issues, pullRequests, readiness }) {
  const { awaits, ...shown } = state;
  return {
    issue: group.rootIssueNumber,
    title: issues.get(group.rootIssueNumber)?.title ?? "",
    status: group.status,
    pull: readiness.get(group.rootIssueNumber)?.independentPolicy
      ? readiness.get(group.rootIssueNumber).pullRequest : openPullOf(pullRequests, group.rootIssueNumber),
    run: null,
    ...shown,
  };
}

// Every root's row.
export function issueStates(context) {
  const { groups } = context;
  const states = new Map(groups.map((group) => [group.rootIssueNumber, rootState(group, context)]));
  settleWaits(states);
  holdBehind(states, groups);
  return groups
    .map((group) => rootRow(group, states.get(group.rootIssueNumber), context))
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
