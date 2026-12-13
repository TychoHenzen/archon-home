// A quiet hold that the build queue releases, on one issue of a fake GitHub
// (fake-issue.mjs): a stage stopped on #50 and the resolver chose to hold it
// with a reason (act), reask releases it with a "Trying again" note
// (release), and the next run routes it (route). Only gh is faked.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actCommand, routeOf } from "../pbi.mjs";
import { readPending } from "../pending.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "../reask.mjs";

export const repository = "o/r";
export const ISSUE = 50;
export const REASON =
  "Merge main into the branch first, then rerun the example check.";
export const STALE =
  "The workflow held #50 when a stage stopped, wrote this reason, and then " +
  "released the hold to try again. The reason says what the next run " +
  "should try. It was written when the issue was held, so parts of it may " +
  "be out of date. Check each part against GitHub first, and drop any part " +
  "that no longer applies.";
export const DIRECTION = `${STALE} The hold's reason: ${REASON}`;

export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "pbi-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The stage `owner` stopped on #50, and the resolver answered with a hold
// that carries `reason`. Act reads both from the run's folder, where settle
// and keep-resolve leave them.
export function stopped(t, owner, reason = REASON) {
  const dir = scratch(t);
  const blocked = `${owner} stopped before it finished.`;
  const step = { issue: ISSUE, owner, outcome: "blocked", blocked };
  const stop = {
    decision: "resolve",
    step,
    parked: false,
    issue: ISSUE,
    blocked,
    unblocks_when: "Someone fixes it.",
    note: "",
    owners: owner,
    question: "",
  };
  writeFileSync(join(dir, "settled.json"), JSON.stringify(stop));
  const resolved = {
    act: "hold",
    owner: "",
    note: "",
    waits_on: "",
    moves_to: "",
    question: "",
    reason,
  };
  writeFileSync(join(dir, "resolved.json"), JSON.stringify(resolved));
  return dir;
}

export function act(hub, dir) {
  const args = { queue: "build", repository, dir, repo: dir };
  return JSON.parse(actCommand(args, hub.deps).out);
}

// The build queue's reask over #50.
export function release(hub) {
  const issues = [{ number: ISSUE, state: "open", comments: [...hub.comments] }];
  const groups = [{ rootIssueNumber: ISSUE }];
  const plan = reaskPlan({ groups, issues, asking: new Set() });
  return sweep({ plan, repository, cwd: ".", deadline: BUDGET_MS }, hub.deps);
}

const root = {
  rootIssueNumber: ISSUE,
  order: 0,
  reasons: [],
  unfinishedBranch: false,
};

// The three roots the examples hold, as the queue classifies them.
export const ROOTS = {
  // E1: a Todo root, which the build queue builds from its spec.
  build: {
    queue: "build",
    flow: "spec",
    group: { ...root, kind: "eligible", status: "Todo", build: "plain", flow: "spec", openPullRequest: false },
    verdicts: new Map(),
  },
  // E2: an In Progress root with an open pull request, which the merge
  // queue takes once its readiness check passes.
  merge: {
    queue: "merge",
    flow: "spec",
    group: { ...root, kind: "in-progress", status: "In Progress", build: "plain", flow: "spec", openPullRequest: true },
    verdicts: new Map([[ISSUE, { ready: true, reviewed: true }]]),
  },
  // E3: a Backlog root, which the refine queue refines.
  refine: {
    queue: "refine",
    flow: "spec",
    group: { ...root, kind: "needs-refinement", status: "Backlog", build: "plain", flow: "spec", openPullRequest: false },
    verdicts: new Map(),
  },
};

// One step's route for #50 in the run folder `dir`, reading its comments.
export function route(hub, dir, kind) {
  const { queue, flow, group, verdicts } = ROOTS[kind];
  const history = join(dir, "history.json");
  const classified = { groups: [group], missingEvidence: [], branches: [] };
  const queueOf = () => ({ classified, verdicts });
  const pendingOf = (repo, issue) => readPending(repo, issue, hub.gh);
  const where = { queue, repository, dir, history, issue: String(ISSUE), flow };
  return routeOf(where, { queueOf, pendingOf });
}

export const retryNotes = (hub) =>
  hub.comments.filter(({ body }) => body.includes("## Trying again"));
