// The one cheap GitHub query from which every queue detects changed Project facts.
import { readChange } from "./change-read.mjs";
import { evidenceOf } from "./change-watch.mjs";

// How many open pull requests and active Project items one read of the query lists. A repository with
// more has nothing the pick can judge a change by, and it reads the whole Project.
const LIST = 100;

export const PROBE_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pushedAt
    refs(refPrefix: "refs/heads/", first: 0) { totalCount }
    issues(first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { number updatedAt } }
    pullRequests(first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { number updatedAt } }
    openPulls: pullRequests(states: OPEN, first: ${LIST}) { totalCount nodes { number headRefName isCrossRepository } }
    projectsV2(first: 10) {
      totalCount
      nodes {
        number
        updatedAt
        items(first: 0) { totalCount }
        active: items(first: ${LIST}, query: "-status:Done") {
          totalCount
          nodes {
            status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            content {
              __typename
              ... on Issue {
                number
                state
                updatedAt
                comments { totalCount }
                parent { number }
                subIssuesSummary { total }
                issueDependenciesSummary { blockedBy totalBlockedBy }
              }
              ... on PullRequest { number state updatedAt }
            }
          }
        }
      }
    }
  }
}`;

// What the query read: the `fingerprint` that compares equal only when nothing it shows has changed, and
// the `watch`. Throws when gh fails or GitHub answers without the repository.
export function probe(repository, options = {}) {
  const [owner, name] = String(repository).split("/");
  const args = ["api", "graphql", "-f", `query=${PROBE_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  const found = JSON.parse(readChange(args, options))?.data?.repository;
  if (!found) {
    throw new Error(`GitHub answered the change query for ${repository} without the repository`);
  }
  return evidenceOf(found);
}

