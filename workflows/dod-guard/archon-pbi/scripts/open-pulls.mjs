// The GitHub read behind merge readiness (ready.mjs): the repository's open
// pull requests, read once per whole read of the Project and sorted by head
// branch. Before #212 each In Progress root with a delivery branch cost its
// own request, so a queue held by the merge gate spent one request per
// waiting root on every fire that read the whole Project.
import { spawnSync } from "node:child_process";
import { retryingReads } from "../../archon-shared/scripts/gh-read.mjs";

const readGh = retryingReads(spawnSync);
const PAGE = 100;

// One page of open pull requests with what pullReadiness reads of each.
export const PULL_REQUEST_QUERY = `
query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: ${PAGE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        headRefName
        isCrossRepository
        reviews(first: 100) { pageInfo { hasNextPage } nodes { databaseId body } }
      }
    }
  }
}`;

// `after` is the cursor the page before gave, or null for the first page.
function readPage(gh, { owner, name }, after) {
  const fields = { owner, name, ...(after === null ? {} : { after }) };
  const args = ["api", "graphql", "-f", `query=${PULL_REQUEST_QUERY}`];
  for (const [key, value] of Object.entries(fields)) {
    args.push("-f", `${key}=${value}`);
  }
  const result = gh("gh", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`gh could not read the open pull requests of ${owner}/${name}: ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout).data.repository.pullRequests;
}

// Every open pull request of the repository, grouped by head branch.
function readAll(gh, repository) {
  const found = new Map();
  let after = null;
  do {
    const { nodes, pageInfo } = readPage(gh, repository, after);
    for (const pull of nodes) {
      found.set(pull.headRefName, [...(found.get(pull.headRefName) ?? []), pull]);
    }
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after !== null);
  return found;
}

// Only a candidate independent policy PR needs this extra query. Read exact
// head/base, sole closing issue and all paths (at most six policy files).
export const POLICY_PULL_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number state headRefName headRefOid baseRefName baseRefOid isCrossRepository
      headRepository { nameWithOwner }
      closingIssuesReferences(first: 2) { totalCount nodes { number repository { nameWithOwner } } }
      files(first: 7) { totalCount nodes { path changeType } }
    }
  }
}`;

function readPolicy(gh, { owner, name }, number) {
  const args = ["api", "graphql", "-f", `query=${POLICY_PULL_QUERY}`,
    "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`];
  const result = gh("gh", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gh could not read policy pull #${number}: ${result.stderr.trim()}`);
  const pull = JSON.parse(result.stdout).data?.repository?.pullRequest;
  return pull ? [pull] : [];
}

// `readPulls(branch)` for readiness. The first call reads every open pull
// request, 100 to a page, and each call after it answers from that list, so
// the requests of a whole read depend on the open pull requests and never on
// the In Progress roots that ask. A read that asks nothing, because no root
// has a delivery branch, spends no request. A failed read throws. `gh` is the
// test seam.
export function ghPulls(repository, gh = readGh) {
  const [owner, name] = repository.split("/");
  let byBranch = null;
  return (branch, policyNumber) => {
    if (policyNumber) return readPolicy(gh, { owner, name }, policyNumber);
    byBranch ??= readAll(gh, { owner, name });
    return byBranch.get(branch) ?? [];
  };
}
