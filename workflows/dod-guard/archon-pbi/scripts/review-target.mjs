import { execFileSync } from "node:child_process";

function requireReviewSelection(repository, pullRequest) {
  if (typeof repository !== "string" ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/(?!\.{1,2}$)[\w.-]+$/u.test(repository)) {
    throw new Error("Expected selected review repository owner/name");
  }
  if (!Number.isSafeInteger(pullRequest) || pullRequest < 1) {
    throw new Error("Expected selected review pull request number");
  }
}

export function verifiedReviewTarget(repository, pullRequest, readPull = (repo, number) =>
  JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${number}`], { encoding: "utf8" }))) {
  requireReviewSelection(repository, pullRequest);
  const pull = readPull(repository, pullRequest);
  if (pull.state !== "open") {
    throw new Error(`pull request #${pullRequest} is not open`);
  }
  if (pull.head?.repo?.full_name?.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(`pull request #${pullRequest} does not have a verifiable same-repository head`);
  }
  if (!pull.head.ref || !/^[0-9a-f]{40}$/iu.test(pull.head.sha ?? "")) {
    throw new Error(`pull request #${pullRequest} does not have a verifiable same-repository head`);
  }
  return { branch: pull.head.ref, head: pull.head.sha };
}
