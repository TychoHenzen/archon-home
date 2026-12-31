import { sweep, reaskPlan } from "./reask.mjs";

export const at = {
  repository: "o/r",
  issue: 42,
  reason: "Retry the reviewed branch from a fresh planner",
};
export const target = { number: 75, head: "a".repeat(40) };
export const classify = (hub, reviewBusy = false) => reaskPlan({
  groups: [{ rootIssueNumber: 42 }],
  issues: [{ number: 42, state: "open", comments: hub.comments }],
  asking: new Set(),
  reviewBlocked: () => reviewBusy,
});

export const tick = (hub, now, options = {}) => {
  const { reviewBusy = false, ...overrides } = options;
  return sweep(
    {
      plan: classify(hub, reviewBusy),
      repository: at.repository,
      cwd: ".",
      deadline: 9e9,
      reviewBlocked: overrides.reviewBlocked ?? (() => reviewBusy),
    },
    { ...hub.deps, now: () => now, ...overrides },
  );
};
