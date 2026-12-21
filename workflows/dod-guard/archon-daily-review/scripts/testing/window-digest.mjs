// A digest read through a fake archon, for the tests of the window and of the
// open list collect reads (review-window.test.mjs, review-open.test.mjs).
import { initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { gather } from "../collect.mjs";
import { fakeRun, ok } from "./fakes.mjs";
import { NOW } from "./window-runs.mjs";

const RUNS = "archon workflow runs --all --json --verbose";
const WORKFLOWS = { workflows: [{ name: "pbi-build-queue" }] };

// An archon that lists `all` as `archon workflow runs` does: the newest
// `--limit` of them. `limits`, when given, collects each limit it was asked for.
const newest = (all, limits) => (said) => {
  const limit = Number(said.split("--limit ")[1]);
  limits?.push(limit);
  return ok({ runs: all.slice(0, limit) });
};

function archonWith(runs, open, limits) {
  return fakeRun([
    [`${RUNS} --open`, newest(open)],
    [`${RUNS} --limit`, newest(runs, limits)],
    ["archon workflow list --json", ok(WORKFLOWS)],
    ["archon project list --json", ok({ projects: [] })],
  ]);
}

// `runs` are the window's runs and `open` the failed runs nothing picked up,
// both newest first. `hours` is the window's length. `clock(limits)` is the time
// collect has been running, in ms; by default none passes. The returned
// `limits` are the limits the window's reads asked for.
export function digestOver(t, runs, { hours = 24, open = [], clock = () => 0 } = {}) {
  const limits = [];
  const digest = gather({
    run: archonWith(runs, open, limits).fn,
    git: runGit,
    triggersDir: scratch(t, "rw-triggers-"),
    packDir: initRepo(t, "rw-pack-"),
    now: NOW,
    hours,
    self: "no-such-run",
    read: () => null,
    clock: () => clock(limits),
  });
  return { digest, limits };
}
