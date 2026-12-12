// A Project snapshot in the shape dod-guard's closure.mjs writes it, faked
// for the queue tests: an item with its Status for each root, and the open
// issue behind it.

export const REPO = "o/r";

export const item = (number, status, pulls = []) => ({
  id: `I${number}`,
  contentType: "Issue",
  repository: REPO,
  content: { number, repository: REPO },
  fields: [
    { name: "Status", value: status },
    { name: "Parent issue", value: null },
    { name: "Linked pull requests", value: pulls },
  ],
});

export const issue = (number, over = {}) => ({
  number,
  repository: REPO,
  state: "open",
  state_reason: null,
  title: `issue ${number}`,
  body: "",
  parent: null,
  children: [],
  blockedBy: [],
  comments: [],
  ...over,
});

// A Project whose roots are [number, status] pairs. An In Progress root has
// its own branch with an open pull request.
export const project = (...roots) => ({
  repository: REPO,
  defaultBranch: "main",
  today: "2026-12-09",
  items: roots.map(([number, status]) => item(number, status)),
  issues: roots.map(([number]) => issue(number)),
  pullRequests: [],
  branches: roots
    .filter(([, status]) => status === "In Progress")
    .map(([number]) => ({ name: `codex/${number}-x`, openPullRequest: true })),
});
