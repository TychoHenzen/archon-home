// What the daily review lists for failed runs, for the tests of which later
// run replaces a failed run and why nobody would resume it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions } from "../apply.mjs";
import { gather } from "../collect.mjs";
import {
  cancel, cancellable, decisionsOf, fakeRun, ok,
} from "./fakes.mjs";

const QUEUES = ["refine", "build", "merge"];
const workflows = [
  ...QUEUES.map((queue) => ({ name: `pbi-${queue}-queue` })),
  { name: "clean-house" },
];
export const project = (id, key) => ({
  id, kind: "repo", key, default_cwd: "/nowhere",
});
export const PROJECT = project("p-or", "o/r");
const LIST = "archon workflow runs --all --json --verbose";

// Every queue's binding, as the trigger files that still exist.
function bindingsIn(t) {
  const triggersDir = scratch(t, "review-triggers-");
  for (const queue of QUEUES) {
    const bindingId = `b-${queue}`;
    const launch = { workflowName: `pbi-${queue}-queue` };
    const binding = { bindingId, launch };
    const path = join(triggersDir, `${bindingId}.json`);
    writeFileSync(path, JSON.stringify({ binding }));
  }
  return triggersDir;
}

// What the daily review lists for each failed run among `runs`: its issue
// and why nobody would resume it, as collect writes them into the digest.
export function reviewed(t, runs, projects = [PROJECT]) {
  const failed = runs.filter(({ status }) => status === "failed");
  const archon = fakeRun([
    [`${LIST} --open`, ok({ runs: failed })],
    [LIST, ok({ runs })],
    ["archon workflow list --json", ok({ workflows })],
    ["archon project list --json", ok({ projects })],
    ["gh api repos/o/r/issues/", ok({ state: "open", title: "t" })],
  ]);
  const digest = gather({
    run: archon.fn,
    git: runGit,
    triggersDir: bindingsIn(t),
    packDir: scratch(t, "review-pack-"),
    now: Date.parse("2026-12-03T17:10:00Z"),
    hours: 24,
    self: "self",
  });
  return { ...digest, limit: 10 };
}
export const listed = (digest, { id }) => {
  const { issue, stale } = digest.open.find((entry) => entry.id === id);
  return { issue, stale };
};
export const replacedBy = ({ id }) => ({
  kind: "superseded",
  reason: `a later run on the same work completed (${id})`,
});

// What apply does with a cancel of `failed`: the stale reasons it checked
// again, and whether it cancelled the run.
export function cancelled(t, digest, failed) {
  const archon = cancellable([failed.id]);
  const { applied } = applyDecisions({
    run: archon.fn,
    git: runGit,
    triggersDir: scratch(t),
    digest,
    decisions: decisionsOf([cancel(failed.id)]),
  });
  const abandon = `archon workflow abandon ${failed.id} --json`;
  return {
    checked: applied.map(({ stale }) => stale),
    cancelled: archon.calls.includes(abandon),
  };
}
