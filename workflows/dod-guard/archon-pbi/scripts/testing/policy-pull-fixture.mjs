import { issue, item } from "./fake-project.mjs";

export const REPO = "TychoHenzen/odd-assembly";
export const HEAD = "a".repeat(40);
export const BASE = "b".repeat(40);
export const BRANCH = "codex/ci-bound-game-test-waits";
export const snapshot = {
  repository: REPO, defaultBranch: "main",
  items: [{
    ...item(85, "In Progress", [{ repository: REPO, number: 86 }]),
    repository: REPO, content: { repository: REPO, number: 85 },
  }],
  issues: [{ ...issue(85), repository: REPO, body: "<!-- archon:spec kind=feature -->" }],
  branches: [{ name: BRANCH, openPullRequest: true }],
  pullRequests: [{
    number: 86, repository: REPO, state: "open",
    head: { repository: REPO, ref: BRANCH, sha: HEAD }, base: { ref: "main", sha: BASE },
  }],
};
export const pull = {
  number: 86, state: "OPEN", headRefName: BRANCH, headRefOid: HEAD,
  isCrossRepository: false, headRepository: { nameWithOwner: REPO },
  baseRefName: "main", baseRefOid: BASE,
  closingIssuesReferences: { totalCount: 1, nodes: [{ number: 85, repository: { nameWithOwner: REPO } }] },
  files: { totalCount: 2, nodes: [
    { path: "scripts/common.ps1", changeType: "MODIFIED" },
    { path: "scripts/test-server.ps1", changeType: "MODIFIED" },
  ] },
};
