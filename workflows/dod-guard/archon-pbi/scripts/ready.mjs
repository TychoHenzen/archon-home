// When an In Progress root belongs to the merge queue rather than the build
// queue: its codex/<n>- branch has one open pull request from this
// repository. The merge queue takes over the moment the draft exists and runs
// the one review, its fix and the merge (owner, 2026-12-01); before that the
// build queue held a root until its review threads were all resolved, so the
// merge queue's own session had nothing left to do but run complete-pr.
//
// `reviewed` says whether the one review-pr review exists, which fit
// (pbi.mjs) reads so no stage runs a second one. The review's head is not
// compared with the pull request's: a fix, a check repair or a conflict merge
// pushes after the review, and a moved head needs fresh checks, never a
// second review.
import { spawnSync } from "node:child_process";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { retryingReads } from "../../archon-shared/scripts/gh-read.mjs";

const { existingReview } = await importDodGuard("skills", "review-pr", "scripts", "lib", "posted-review.mjs");
const readGh = retryingReads(spawnSync);

function notReady(reason, pullRequest = 0, reviewed = false) {
  return { ready: false, pullRequest, reason, reviewed };
}

// `pull` is one pull request as PULL_REQUEST_QUERY reads it.
export function pullReadiness(pull) {
  const number = pull.number;
  const reviews = pull.reviews.nodes.map((review) => ({ id: review.databaseId, body: review.body }));
  // ASSUMPTION: a pull request with more than 100 reviews has its review-pr
  // review among them; reading it as unreviewed could start a second review.
  const reviewed = existingReview(reviews).found || pull.reviews.pageInfo.hasNextPage;
  const state = reviewed ? "is reviewed" : "has no review-pr review yet";
  return { ready: true, pullRequest: number, reason: `#${number} is open and ${state}`, reviewed };
}

// The root's delivery branches, from the closure snapshot's branch list.
export function deliveryBranches(issue, branches) {
  return branches.filter((branch) => branch.name.startsWith(`codex/${issue}-`) && branch.openPullRequest === true);
}

// `readPulls(branch)` returns the open pull requests whose head is that branch.
export function readiness(issue, branches, readPulls) {
  const open = deliveryBranches(issue, branches);
  if (open.length === 0) {
    return notReady(`#${issue} has no codex/${issue}- branch with an open pull request`);
  }
  if (open.length > 1) {
    return notReady(`#${issue} has several open delivery branches: ${open.map(({ name }) => name).join(", ")}`);
  }
  const pulls = readPulls(open[0].name).filter((pull) => !pull.isCrossRepository);
  if (pulls.length !== 1) {
    const found = pulls.map(({ number }) => `#${number}`).join(", ") || "none";
    return notReady(`${open[0].name} has ${pulls.length} open pull requests from this repository (${found})`);
  }
  return pullReadiness(pulls[0]);
}

export const PULL_REQUEST_QUERY = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, headRefName: $branch, first: 5) {
      nodes {
        number
        isCrossRepository
        reviews(first: 100) { pageInfo { hasNextPage } nodes { databaseId body } }
      }
    }
  }
}`;

// The GitHub read behind readiness, one GraphQL call per delivery branch.
export function ghPulls(repository) {
  const [owner, name] = repository.split("/");
  return (branch) => {
    const args = ["api", "graphql", "-f", `query=${PULL_REQUEST_QUERY}`];
    args.push("-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `branch=${branch}`);
    const result = readGh("gh", args, { encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`gh could not read the pull requests of ${branch}: ${result.stderr.trim()}`);
    }
    return JSON.parse(result.stdout).data.repository.pullRequests.nodes;
  };
}
