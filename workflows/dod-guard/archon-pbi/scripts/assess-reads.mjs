// The GitHub reads that assess.md's rules need. read() makes them through
// `gh(args)`, which returns stdout or throws, so the tests drive it offline.

import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";
import { declaresOrdinary } from "./assess-reading.mjs";
import { LINKED_PULL_QUERY, linkedOrdinaryPull } from "./assess-linked.mjs";

// ASSUMPTION: GitHub works out a new head's mergeability within a few seconds;
// past these reads the session reads it again rather than the script guess.
const MERGEABLE_READS = 4;
const MERGEABLE_WAIT_MS = 3000;

export const PULLS_QUERY = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, headRefName: $branch, first: 5) {
      nodes {
        number isDraft isCrossRepository mergeable headRefOid body
        reviews(first: 100) { pageInfo { hasNextPage } nodes { databaseId body } }
        reviewThreads(first: 100) {
          pageInfo { hasNextPage }
          nodes { isResolved comments(first: 1) { nodes { databaseId } } }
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

function graphql(gh, query, fields) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [name, value] of Object.entries(fields)) {
    args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  }
  return JSON.parse(gh(args)).data.repository;
}

function readPulls(gh, { repository, branch }, wait) {
  const [owner, name] = repository.split("/");
  for (let read = 1; ; read += 1) {
    const pulls = graphql(gh, PULLS_QUERY, { owner, name, branch }).pullRequests.nodes.filter(
      (pull) => !pull.isCrossRepository,
    );
    if (read >= MERGEABLE_READS || !pulls.some((pull) => pull.mergeable === "UNKNOWN")) {
      return pulls;
    }
    wait(MERGEABLE_WAIT_MS);
  }
}

function readChecks(gh, repository, number) {
  const [owner, name] = repository.split("/");
  const commit = graphql(gh, CHECKS_QUERY, { owner, name, number }).pullRequest.commits.nodes[0]?.commit;
  if (!commit) {
    return null;
  }
  const empty = { pageInfo: { hasNextPage: false }, nodes: [] };
  return { oid: commit.oid, contexts: commit.statusCheckRollup?.contexts ?? empty };
}

// Everything decide() reads. The issue's body and comments matter only to a
// plan build, which sorts the path and finds the handoff from them.
export function read({ repository, issue, build, chose = "" }, gh, wait) {
  const refs = JSON.parse(gh(["api", `repos/${repository}/git/matching-refs/heads/codex/${issue}-`]));
  const branches = refs.map((ref) => ({ name: ref.ref.replace(/^refs\/heads\//u, ""), sha: ref.object.sha }));
  const pulls = branches.length === 1 ? readPulls(gh, { repository, branch: branches[0].name }, wait) : [];
  const checks = pulls.length === 1 ? readChecks(gh, repository, pulls[0].number) : null;
  const facts = { issue, build, chose, branches, pulls, checks, login: "", body: "", comments: [] };
  if (build !== "plan" || chose) {
    return facts;
  }
  facts.login = gh(["api", "user", "--jq", ".login"]).trim();
  facts.body = JSON.parse(gh(["api", `repos/${repository}/issues/${issue}`])).body ?? "";
  const commentsPath = `repos/${repository}/issues/${issue}/comments?per_page=100`;
  facts.comments = JSON.parse(gh(["api", "--paginate", "--slurp", commentsPath])).flat(1);
  if (pulls.length === 1 && declaresOrdinary(pulls[0])) {
    const [owner, name] = repository.split("/");
    const linked = graphql(gh, LINKED_PULL_QUERY, { owner, name, number: issue });
    facts.linkedOrdinary = linkedOrdinaryPull(linked, { repository, branch: branches[0], pull: pulls[0] });
  }
  return facts;
}

// gh for assess's reads, each asked again after a failure that passes on its
// own (gh-read.mjs). `seams` are the tests'.
export const assessGh = (seams = {}) =>
  ghCalls({
    ...seams,
    options: { maxBuffer: 64 * 1024 * 1024 },
    failure: (args, said) => `gh ${args.slice(0, 2).join(" ")} failed: ${said}`,
  });

export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
