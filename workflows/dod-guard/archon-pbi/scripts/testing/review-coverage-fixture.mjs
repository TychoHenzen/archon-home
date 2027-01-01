const HEAD = "a".repeat(40);
const BRANCH = "codex/5-thing";
const marker = `<!-- dod-guard:review-pr head=${HEAD} recommendation=REQUEST_CHANGES -->`;
const formal = { databaseId: 7, body: `${marker}\n<!-- dod-guard:review-pr all-findings=105 -->\n` +
  "Findings: 0 BLOCKER, 3 MAJOR, 102 MINOR. Threads to fix: 105." };
const ordinary = "## Convergence\n\n- Handoff: none, ordinary path\n";
const root = (ordinal, isResolved = false) => ({
  id: `thread-${ordinal}`, isResolved, comments: { nodes: [{
    databaseId: ordinal, body: `<!-- dod-guard:review-pr finding=${ordinal} head=${HEAD} -->\nGH-${ordinal}`,
    pullRequestReview: { databaseId: 7 },
  }] },
});
const connection = (nodes, next = false, cursor = "") => ({
  nodes, pageInfo: { hasNextPage: next, endCursor: cursor },
});
const first = (resolved) => Array.from({ length: 100 }, (_, i) => root(i + 1, resolved));
const tail = (resolved) => Array.from({ length: 5 }, (_, i) => root(i + 101, resolved));
const reviewPage = Array.from({ length: 99 }, (_, i) => ({ databaseId: i + 8, body: "" }));
const checks = { oid: HEAD, statusCheckRollup: { contexts: connection([{ name: "ci", isRequired: true,
  conclusion: "SUCCESS", status: "COMPLETED" }]) } };
const pull = (resolved, review = formal) => ({ number: 5, isDraft: true, isCrossRepository: false,
  mergeable: "MERGEABLE", headRefOid: HEAD, body: ordinary,
  reviews: connection([review, ...reviewPage], true, "reviews-1"),
  reviewThreads: connection(first(resolved), true, "threads-1") });

export { HEAD, BRANCH, marker, formal, root, connection, tail, checks, pull };
