// Legacy unmarked issues can already have an ordinary PR. Require the exact
// closing link GitHub reports, not a title-derived branch or a body substring.
export const LINKED_PULL_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    issue(number: $number) {
      closedByPullRequestsReferences(first: 2, includeClosedPrs: false) {
        pageInfo { hasNextPage }
        nodes {
          number state isCrossRepository headRefName headRefOid baseRefName
          repository { nameWithOwner }
        }
      }
    }
  }
}`;

function uniqueLink(linked) {
  const connection = linked.issue?.closedByPullRequestsReferences;
  if (connection?.pageInfo?.hasNextPage !== false || connection.nodes?.length !== 1) return null;
  return connection.nodes[0];
}

function sameDelivery(candidate, { branch, pull }) {
  return candidate.number === pull.number && candidate.headRefName === branch.name &&
    candidate.headRefOid === branch.sha && candidate.headRefOid === pull.headRefOid;
}

// Require one complete open closing-link read, including the repository,
// default base, actual branch and exact current head already read by assess.
export function linkedOrdinaryPull(linked, target) {
  const candidate = uniqueLink(linked);
  return candidate !== null && candidate.state === "OPEN" && candidate.isCrossRepository === false &&
    candidate.repository?.nameWithOwner?.toLowerCase() === target.repository.toLowerCase() &&
    candidate.baseRefName === linked.defaultBranchRef?.name && Boolean(candidate.baseRefName) &&
    sameDelivery(candidate, target);
}
