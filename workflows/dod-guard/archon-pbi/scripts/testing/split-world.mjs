import { issue, item, REPO } from "./fake-project.mjs";

// CardCleaner, 2026-12-21: #585 groups #591, #593, #596 and #603, and was
// reopened as In Progress with no pull request of its own. Here #10 is that
// parent, #11 a closed sub-issue and #12 an open one with its own branch and
// open pull request #70.
export const pull = (number, state = "open") => ({
  number,
  repository: REPO,
  state,
  mergedAt: null,
  head: { repository: REPO, ref: `codex/12-x`, sha: "abc1234" },
  base: { ref: "main" },
});

const under = (found, parentNumber) => ({
  ...found,
  fields: found.fields.map((field) =>
    field.name === "Parent issue" ? { ...field, value: { repository: REPO, number: parentNumber } } : field,
  ),
});
export const child = (number, status, pulls = []) => under(item(number, status, pulls), 10);

export function world({ parentPulls = [], parentBranch = false, status = "In Progress", extra = {} } = {}) {
  const linked = [{ repository: REPO, number: 70 }];
  return {
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-23",
    items: [
      item(10, status, parentPulls),
      child(11, "Done"),
      child(12, "In Progress", linked),
    ],
    issues: [
      issue(10, {
        children: [
          { repository: REPO, number: 11 },
          { repository: REPO, number: 12 },
        ],
      }),
      issue(11, { state: "closed", state_reason: "completed", parent: { repository: REPO, number: 10 } }),
      issue(12, { parent: { repository: REPO, number: 10 }, ...extra }),
    ],
    pullRequests: [pull(70), ...parentPulls.map(({ number }) => pull(number))],
    branches: [
      { name: "codex/12-x", openPullRequest: true },
      ...(parentBranch ? [{ name: "codex/10-x", openPullRequest: false }] : []),
    ],
  };
}

export const roots = (classified) => classified.groups.map(({ rootIssueNumber }) => rootIssueNumber);
