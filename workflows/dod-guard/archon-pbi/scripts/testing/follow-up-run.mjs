// A wait with a follow-up on one issue of a fake GitHub (fake-issue.mjs):
// the build stopped on #44 and the resolver chose to wait for #54
// (stopped), the act node holds #44 (act), the build queue's reask releases
// it (release), and the next run routes it (route). Only gh is faked.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeOf } from "../pbi-route.mjs";
import { actCommand } from "../pbi-settle.mjs";
import { readPending } from "../pending.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "../reask.mjs";

export const repository = "o/r";
export const FOLLOW_UP =
  "Merge main into the branch, then run the tests again.";
export const REASON = "The build needs the parser change that #54 makes.";
export const STALE =
  "The workflow wrote this follow-up while #44 waited for #54, before #54 " +
  "closed, so parts of it may be out of date. Check each part against " +
  "GitHub first, and drop any part that no longer applies.";

export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "pbi-follow-up-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const blocked = "The tests fail until the parser change in #54 merges.";
const step = { issue: 44, owner: "next-ticket", outcome: "blocked", blocked };
const STOP = { decision: "resolve", step, parked: false, issue: 44, blocked };
const WAIT = { act: "wait", owner: "", note: FOLLOW_UP, waits_on: "#54" };

// The build stopped on #44, and the resolver answered `resolved` over WAIT.
// Act reads both from the run's folder, where settle and keep-resolve leave
// them.
export function stopped(t, resolved = {}) {
  const dir = scratch(t);
  const more = { note: "", owners: "next-ticket", question: "" };
  const stop = { ...STOP, unblocks_when: "#54 merges.", ...more };
  writeFileSync(join(dir, "settled.json"), JSON.stringify(stop));
  const rest = { moves_to: "", question: "", reason: REASON };
  const answer = { ...WAIT, ...rest, ...resolved };
  writeFileSync(join(dir, "resolved.json"), JSON.stringify(answer));
  return dir;
}

export function act(hub, dir) {
  const args = { queue: "build", repository, dir, repo: dir };
  return JSON.parse(actCommand(args, hub.deps).out);
}

// The build queue's reask over #44.
export function release(hub) {
  const issues = [{ number: 44, state: "open", comments: [...hub.comments] }];
  const groups = [{ rootIssueNumber: 44 }];
  const plan = reaskPlan({ groups, issues, asking: new Set() });
  const deadline = BUDGET_MS;
  return sweep({ plan, repository, cwd: ".", deadline }, hub.deps);
}

// #44 is an In Progress spec root, which the build queue resumes with its
// build.
const group = {
  rootIssueNumber: 44,
  order: 0,
  kind: "in-progress",
  status: "In Progress",
  build: "plain",
  flow: "spec",
  reasons: [],
  unfinishedBranch: false,
  openPullRequest: false,
};
const classified = { groups: [group], missingEvidence: [] };
const queueOf = () => ({ classified, verdicts: new Map() });

// One step's route in the run folder `dir`, reading #44's comments.
export function route(hub, dir) {
  const history = join(dir, "history.json");
  const where = { queue: "build", repository, dir, history };
  const pendingOf = (repo, issue) => readPending(repo, issue, hub.gh);
  const args = { ...where, issue: "44", flow: "spec" };
  return routeOf(args, { queueOf, pendingOf });
}

export const followUps = (hub) =>
  hub.comments.filter(({ body }) => body.includes(FOLLOW_UP));
