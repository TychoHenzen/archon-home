// The next step's route for #50 once its quiet hold is released
// (retry-run.mjs): the queue classifies the root, route reads the issue's
// comments for the directions that wait on it, and only gh is faked.

import { join } from "node:path";
import { routeOf } from "../pbi-route.mjs";
import { readPending } from "../pending.mjs";
import { ISSUE, repository } from "./retry-run.mjs";

const root = {
  rootIssueNumber: ISSUE,
  order: 0,
  reasons: [],
  unfinishedBranch: false,
  build: "plain",
  flow: "spec",
};
const todo = { kind: "eligible", status: "Todo", openPullRequest: false };
const backlog = {
  kind: "needs-refinement",
  status: "Backlog",
  openPullRequest: false,
};
const progress = { kind: "in-progress", status: "In Progress" };
const ready = new Map([[ISSUE, { ready: true, reviewed: true }]]);

// The three roots the examples hold, as the queue classifies them. E1 is a
// Todo root, which the build queue builds from its spec. E2 is an In
// Progress root with an open pull request, which the merge queue takes once
// its readiness check passes. E3 is a Backlog root, which the refine queue
// refines.
const ROOTS = {
  build: { queue: "build", group: { ...root, ...todo }, verdicts: new Map() },
  merge: {
    queue: "merge",
    group: { ...root, ...progress, openPullRequest: true },
    verdicts: ready,
  },
  refine: {
    queue: "refine",
    group: { ...root, ...backlog },
    verdicts: new Map(),
  },
};

// One step's route for #50 in the run folder `dir`, reading its comments.
export function route(hub, dir, kind) {
  const { queue, group, verdicts } = ROOTS[kind];
  const history = join(dir, "history.json");
  const classified = { groups: [group], missingEvidence: [], branches: [] };
  const queueOf = () => ({ classified, verdicts });
  const pendingOf = (repo, issue) => readPending(repo, issue, hub.gh);
  const flow = "spec";
  const where = { queue, repository, dir, history, issue: String(ISSUE), flow };
  return routeOf(where, { queueOf, pendingOf });
}
