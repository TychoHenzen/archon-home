// Bounded GitHub reads used by the assessment stage.
export const REVIEW_NODE_FIELDS = "databaseId body commit { oid } author { ... on User { databaseId } }";
export const REVIEW_THREAD_NODE_FIELDS =
  "id isResolved comments(first: 1) { nodes { databaseId body path subjectType " +
  "originalCommit { oid } author { ... on User { databaseId } } pullRequestReview { databaseId } } }";

export const PULLS_QUERY = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, headRefName: $branch, first: 5) {
      nodes {
        number isDraft isCrossRepository mergeable headRefOid body
        reviews(first: 100) { pageInfo { hasNextPage endCursor } nodes { ${REVIEW_NODE_FIELDS} } }
        reviewThreads(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes { ${REVIEW_THREAD_NODE_FIELDS} }
        }
      }
    }
  }
}`;

export const CHECKS_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          __typename
          ... on CheckRun { name status conclusion startedAt isRequired(pullRequestNumber: $number) }
          ... on StatusContext { context state createdAt isRequired(pullRequestNumber: $number) }
        }
      } } } } }
    }
  }
}`;
