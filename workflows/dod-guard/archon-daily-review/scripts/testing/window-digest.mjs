// A digest read through a fake archon, for the tests of the window and of the
// open list collect reads (review-window.test.mjs, review-open.test.mjs).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { gather } from "../collect.mjs";
import { fakeRun, ok } from "./fakes.mjs";
import { NOW } from "./window-runs.mjs";

// Writes `bindings`, as { id, workflow, seconds, cwd, inputs }, into a
// triggers folder the way Archon keeps them.
function triggersFor(t, bindings) {
  const dir = scratch(t, "rw-triggers-");
  for (const { id, workflow, seconds, cwd = "/nowhere", inputs = {} } of bindings) {
    const binding = { bindingId: id, launch: { cwd, workflowName: workflow, inputs } };
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ binding, schedule: { intervalSeconds: seconds } }));
  }
  return dir;
}

const RUNS = "archon workflow runs --all --json --verbose";
const WORKFLOWS = { workflows: [{ name: "pbi-build-queue" }] };

// An archon that lists `all` as `archon workflow runs` does: the newest
// `--limit` of them. `limits`, when given, collects each limit it was asked for.
const newest = (all, limits) => (said) => {
  const limit = Number(said.split("--limit ")[1]);
  limits?.push(limit);
  return ok({ runs: all.slice(0, limit) });
};

function archonWith({ runs, open, limits, live, projects }) {
  return fakeRun([
    [`${RUNS} --open`, newest(open)],
    [`${RUNS} --status`, () => ok({ runs: live })],
    [`${RUNS} --limit`, newest(runs, limits)],
    ["archon workflow list --json", ok(WORKFLOWS)],
    ["archon project list --json", ok({ projects })],
    ["gh search issues --repo o/r --state open dod-guard-parked --json number,title --limit 100", ok([])],
  ]);
}

// `runs` are the window's runs and `open` the failed runs nothing picked up,
// both newest first; `live` are the pending and running runs Archon lists,
// whenever they began. `hours` is the window's length and `now` the time of the
// digest. `bindings` are the trigger files and `tasks` the machine's Archon
// tasks. `clock(limits)` is the time collect has been running, in ms; by
// default none passes. The returned `limits` are the limits the window's reads
// asked for.
export function digestOver(t, runs, options = {}) {
  const { hours = 24, open = [], live = [], clock = () => 0, bindings = [], tasks, now = NOW, projects = [] } = options;
  const limits = [];
  const digest = gather({
    run: archonWith({ runs, open, limits, live, projects }).fn,
    git: runGit,
    triggersDir: triggersFor(t, bindings),
    packDir: initRepo(t, "rw-pack-"),
    now,
    hours,
    self: "no-such-run",
    read: () => null,
    clock: () => clock(limits),
    ...(tasks ? { tasks: () => tasks } : {}),
  });
  return { digest, limits };
}
