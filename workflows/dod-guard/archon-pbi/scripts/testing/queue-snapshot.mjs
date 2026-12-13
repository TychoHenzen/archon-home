import { issue, item, REPO } from "./fake-project.mjs";

// A Backlog root, a Todo root with no refined body, and an In Progress root
// with an open pull request: one root for each queue.
export const snapshot = {
  repository: REPO,
  defaultBranch: "main",
  today: "2026-11-23",
  items: [item(1, "Backlog"), item(2, "Todo"), item(3, "In Progress")],
  issues: [issue(1), issue(2), issue(3)],
  pullRequests: [],
  branches: [{ name: "codex/3-x", openPullRequest: true }],
};
