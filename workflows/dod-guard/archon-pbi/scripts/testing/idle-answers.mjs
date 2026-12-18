// What GraphQL answers the idle-fire tests' stubbed GitHub (idle-github.mjs) for the change query
// (unchanged.mjs) and for the read of changed issues (details.mjs), from the Project's rows (idle-rows.mjs).
import { childrenOf, REPO } from "./idle-rows.mjs";

const EARLY = "2026-12-10T08:00:00Z";
const upper = (value) => value.toUpperCase();

// The counts of sub-issues and blockers an active item shows.
function linkCounts(rows, row) {
  const blockers = row.issue?.blockedBy ?? [];
  return {
    subIssuesSummary: { total: childrenOf(rows, row).length },
    issueDependenciesSummary: {
      blockedBy: blockers.filter(({ state }) => state === "open").length,
      totalBlockedBy: blockers.length,
    },
  };
}

const activeNode = (rows, row) => ({
  status: { name: row.status },
  content: {
    __typename: "Issue",
    number: row.number,
    state: upper(row.state),
    updatedAt: row.touched ?? EARLY,
    comments: { totalCount: (row.issue?.comments ?? []).length },
    parent: row.parent ? { number: row.parent } : null,
    ...linkCounts(rows, row),
  },
});

const pullNode = ({ number }) => ({
  number: 1000 + number,
  headRefName: `codex/${number}-x`,
  isCrossRepository: false,
});

// The Project's row in the change query: its fingerprint values and the active items of the watch.
function projectOf(rows, { changed, moved }) {
  const active = rows.filter((row) => row.status !== "Done");
  return {
    number: 1,
    updatedAt: moved > changed ? moved : changed,
    items: { totalCount: rows.length },
    active: { totalCount: active.length, nodes: active.map((row) => activeNode(rows, row)) },
  };
}

const repositoryOf = (rows, state) => {
  const { changed, pushed } = state;
  const pulls = rows.filter((row) => row.pull);
  const newest = pulls.length ? [{ number: 1000 + pulls.at(-1).number, updatedAt: pushed }] : [];
  return {
    pushedAt: pushed,
    refs: { totalCount: 1 + rows.filter((row) => row.pull || row.branch).length },
    issues: { totalCount: rows.length, nodes: [{ number: rows.length, updatedAt: changed }] },
    pullRequests: { totalCount: pulls.length, nodes: newest },
    openPulls: { totalCount: pulls.length, nodes: pulls.map(pullNode) },
    projectsV2: { totalCount: 1, nodes: [projectOf(rows, state)] },
  };
};

// The change query's answer for `state`: the fingerprint's values and the watch's.
export const probeAnswer = (state) => ({ data: { repository: repositoryOf(state.issues, state) } });

const named = (number) => ({ number, repository: { nameWithOwner: REPO } });
const comment = ({ id, body, author_association: by }) => ({ databaseId: id, body, authorAssociation: by ?? "OWNER" });
const blocker = ({ number, state, repository }) => ({
  number,
  state: upper(state),
  repository: { nameWithOwner: repository },
});
const list = (nodes) => ({ totalCount: nodes.length, nodes });

// One issue as the read of changed issues answers it.
function detailOf(rows, row) {
  const { comments = [], blockedBy = [], body = null, title = `issue ${row.number}` } = row.issue ?? {};
  return {
    number: row.number,
    state: upper(row.state),
    title,
    body: body ?? "",
    labels: { nodes: [] },
    comments: list(comments.map(comment)),
    parent: row.parent ? named(row.parent) : null,
    subIssues: list(childrenOf(rows, row).map(({ number }) => named(number))),
    blockedBy: list(blockedBy.map(blocker)),
  };
}

// The read of changed issues' answer for the aliases a query names.
export function detailAnswer({ issues: rows }, query) {
  const numbers = [...query.matchAll(/\bi(\d+): issue/gu)].map(([, number]) => Number(number));
  const found = numbers.map((number) => [`i${number}`, detailOf(rows, rows.find((row) => row.number === number))]);
  return { data: { repository: Object.fromEntries(found) } };
}
