// When an In Progress root is merge-ready, and so belongs to the merge queue
// rather than the build queue: its codex/<n>- branch has one open pull
// request from this repository, that pull request carries a review-pr
// review, and no unresolved review thread opens with a BLOCKER or MAJOR
// finding. These are the facts assess.md's review-pr, fix-pr-review,
// repair-check and complete-pr conditions read, so the queue and assess agree.
//
// The review's head is not compared with the pull request's: fix-pr-review,
// repair-check and a conflict merge push after the review, and a pull
// request gets one review, so a moved head needs fresh checks, never a second
// review. `reviewed` says whether the one review exists, which fit
// (pbi.mjs) reads so no stage runs a second one.
import { spawnSync } from "node:child_process";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { existingReview, postedFindings } = await importDodGuard(
  "skills",
  "review-pr",
  "scripts",
  "lib",
  "posted-review.mjs",
);

const BLOCKING = new Set(["BLOCKER", "MAJOR"]);

function notReady(reason, pullRequest = 0, reviewed = false) {
  return { ready: false, pullRequest, reason, reviewed };
}

// dod-guard names a finding's severity by its comment's first word; a
// comment without one is MINOR, so a person's remark never blocks.
function severityOf(comment) {
  const reviewId = comment.pullRequestReview?.databaseId ?? null;
  const shaped = { id: comment.databaseId, pull_request_review_id: reviewId, in_reply_to_id: null, body: comment.body ?? "" };
  return postedFindings(reviewId, [shaped])[0]?.severity ?? "MINOR";
}

// `pull` is one pull request as PULL_REQUEST_QUERY reads it.
export function pullReadiness(pull) {
  const number = pull.number;
  const reviews = pull.reviews.nodes.map((review) => ({ id: review.databaseId, body: review.body }));
  const reviewed = existingReview(reviews).found;
  if (pull.reviews.pageInfo.hasNextPage || pull.reviewThreads.pageInfo.hasNextPage) {
    return notReady(`#${number} has more than 100 reviews or review threads, so its findings were not all read`, number, reviewed);
  }
  if (!reviewed) {
    return notReady(`#${number} has no review-pr review`, number);
  }
  const blocking = pull.reviewThreads.nodes
    .filter((thread) => !thread.isResolved)
    .map((thread) => thread.comments.nodes[0])
    .filter((comment) => comment && BLOCKING.has(severityOf(comment)))
    .map((comment) => `GH-${comment.databaseId}`);
  if (blocking.length > 0) {
    return notReady(`#${number} has unresolved BLOCKER or MAJOR findings: ${blocking.join(" ")}`, number, true);
  }
  return {
    ready: true,
    pullRequest: number,
    reason: `#${number} is reviewed and nothing BLOCKER or MAJOR is unresolved`,
    reviewed: true,
  };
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
        reviewThreads(first: 100) {
          pageInfo { hasNextPage }
          nodes { isResolved comments(first: 1) { nodes { databaseId body pullRequestReview { databaseId } } } }
        }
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
    const result = spawnSync("gh", args, { encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`gh could not read the pull requests of ${branch}: ${result.stderr.trim()}`);
    }
    return JSON.parse(result.stdout).data.repository.pullRequests.nodes;
  };
}
