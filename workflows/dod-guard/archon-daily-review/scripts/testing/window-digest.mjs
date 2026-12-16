// A digest read through a fake archon, for the tests of the window collect
// reads (review-window.test.mjs).
import { initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { gather } from "../collect.mjs";
import { fakeRun, ok } from "./fakes.mjs";
import { NOW } from "./window-runs.mjs";

const RUNS = "archon workflow runs --all --json --verbose";
const WORKFLOWS = { workflows: [{ name: "pbi-build-queue" }] };

// An archon that lists `runs` as `archon workflow runs` does: the newest
// `--limit` of them. `limits` collects each limit it was asked for.
function archonWith(runs, limits) {
  const list = (said) => {
    const limit = Number(said.split("--limit ")[1]);
    limits.push(limit);
    return ok({ runs: runs.slice(0, limit) });
  };
  return fakeRun([
    [`${RUNS} --open`, ok({ runs: [] })],
    [`${RUNS} --limit`, list],
    ["archon workflow list --json", ok(WORKFLOWS)],
    ["archon project list --json", ok({ projects: [] })],
  ]);
}

export function digestOver(t, runs, { hours = 24 } = {}) {
  const limits = [];
  const digest = gather({
    run: archonWith(runs, limits).fn,
    git: runGit,
    triggersDir: scratch(t, "rw-triggers-"),
    packDir: initRepo(t, "rw-pack-"),
    now: NOW,
    hours,
    self: "no-such-run",
    read: () => null,
  });
  return { digest, limits };
}
