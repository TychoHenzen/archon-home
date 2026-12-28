import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { guardProblem, provePicked } from "./pick-checks.mjs";
import { pickFrom } from "./pick-read.mjs";
import { gateGroup, gateQueue } from "./testing/gate-queue.mjs";
import { PBI } from "./testing/pbi-run.mjs";

const GUARD = { pluginId: "quality-guard@dod-guard-monorepo", enabled: true, source: { path: "scanner" } };
const GUARD_REGISTRY = { installed: [GUARD] };

test("guardProblem accepts exactly one enabled Codex quality-guard plugin with a local source", () => {
  assert.equal(guardProblem(GUARD_REGISTRY), "");
  assert.match(guardProblem({ installed: [{ ...GUARD, pluginId: "other@x" }] }), /no installed quality-guard/u);
  assert.match(guardProblem({ installed: [{ ...GUARD, enabled: false }] }), /found 0/u);
  assert.match(guardProblem({ installed: [GUARD, { ...GUARD, pluginId: "quality-guard@other" }] }), /found 2/u);
});

// The seams of provePicked, counting what ran. `refused` is what the push
// probe answers and `plugins` what the Codex CLI lists.
const probes = ({ refused = "", plugins = GUARD_REGISTRY } = {}) => {
  const ran = [];
  const seams = {
    probe: () => {
      ran.push("push");
      return refused;
    },
    listing: () => {
      ran.push("plugins");
      return JSON.stringify(plugins);
    },
  };
  return { ran, seams };
};

test("a pick that took no root runs neither the push probe nor the plugin listing", (t) => {
  const registry = join(scratch(t, "pbi-prove-"), "plugins.json");
  const { ran, seams } = probes({ refused: "the token cannot push" });
  for (const state of ["idle", "busy", "preview"]) {
    for (const queue of ["build", "merge"]) {
      provePicked({ state, issue: null, reason: "" }, { queue, registry }, seams);
    }
  }
  provePicked({ state: "picked", issue: 3, reason: "Backlog" }, { queue: "refine", registry }, seams);

  assert.deepEqual(ran, []);
  assert.equal(existsSync(registry), false);
});

test("a picked root of the build or merge queue proves push access and saves the plugin list", (t) => {
  for (const queue of ["build", "merge"]) {
    const registry = join(scratch(t, "pbi-prove-"), "plugins.json");
    const { ran, seams } = probes();
    provePicked({ state: "picked", issue: 3, reason: "Todo" }, { queue, registry }, seams);

    assert.deepEqual(ran, ["push", "plugins"]);
    assert.deepEqual(JSON.parse(readFileSync(registry, "utf8")), GUARD_REGISTRY);
  }
});

test("a picked root fails the pick with the probe's own message when the run cannot push or review", (t) => {
  const registry = join(scratch(t, "pbi-prove-"), "plugins.json");
  const taken = { state: "picked", issue: 3, reason: "Todo" };
  const refused =
    "the GitHub token this run uses cannot push to origin (git push --dry-run: denied); " +
    "give that token write access to the repository's contents";
  const unpushed = probes({ refused });
  assert.throws(() => provePicked(taken, { queue: "build", registry }, unpushed.seams), { message: refused });
  assert.deepEqual(unpushed.ran, ["push"], "the plugin listing does not start once the push is refused");

  const unguarded = probes({ plugins: { installed: [] } });
  assert.throws(() => provePicked(taken, { queue: "merge", registry }, unguarded.seams), /no installed quality-guard plugin; review-pr cannot scan/u);
  const disabled = probes({ plugins: { installed: [{ ...GUARD, enabled: false }] } });
  assert.throws(() => provePicked(taken, { queue: "merge", registry }, disabled.seams), /enabled quality-guard plugin.*found 0/u);
  assert.throws(() => provePicked(taken, { queue: "build" }, probes().seams), /needs --registry/u);
});

test("pick refuses to run outside an Archon run", (t) => {
  const cwd = scratch(t, "pbi-pick-");
  const env = { ...process.env };
  delete env.WORKFLOW_ID;
  const args = [PBI, "pick", "--queue=build", "--workflow=pbi-build-queue", "--repository=o/r", "--merge-limit=3", `--dir=${cwd}`];
  const outside = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env });
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /WORKFLOW_ID is not set/u);
  assert.equal(existsSync(join(cwd, "pick.json")), false);
  // memory.json is written right after the pick asks PowerShell for the
  // headroom, so none means the pick refused before it started one (#142).
  assert.equal(existsSync(join(cwd, "memory.json")), false);
  const unknown = spawnSync(process.execPath, [PBI, "pick", "--queue=ship"], { cwd, encoding: "utf8", env });
  assert.match(unknown.stderr, /unknown queue ship/u);
});

const gateRead = (preview, todoLimit, mergeLimit = null) => ({ classified: gateQueue, verdicts: new Map(), held: new Map(), preview, todoLimit, mergeLimit });

test("pickFrom keeps the refine queue idle at todo_limit ready Todo roots, a pick-only run too", () => {
  for (const preview of [false, true]) {
    const gated = pickFrom("refine", gateRead(preview, 2));
    assert.deepEqual([gated.state, gated.issue], ["idle", null]);
    assert.match(gated.reason, /^Todo roots ready for the build queue: 2 of 2 in Todo .*at or above todo_limit 2;/u);
  }
  assert.deepEqual(pickFrom("refine", gateRead(false, 3)), { state: "picked", issue: 3, reason: "Backlog" });
  assert.deepEqual(pickFrom("refine", gateRead(true, 3)), { state: "preview", issue: 3, reason: "Backlog" });
});

test("pickFrom never gates the merge queue, and resumes the build queue's In Progress root at merge_limit", () => {
  const build = pickFrom("build", gateRead(false, null, 1));
  assert.deepEqual([build.state, build.issue], ["picked", 4]);
  assert.deepEqual(pickFrom("merge", gateRead(false, null)), { state: "idle", issue: null, reason: "no root waits for the merge queue" });
});

// #4 has its open pull request, so it waits for the merge queue, and only the
// two Todo roots are left for the build queue.
test("pickFrom starts no Todo root while merge_limit roots wait for the merge queue, a pick-only run too", () => {
  const merging = { ...gateRead(false, null), verdicts: new Map([[4, { ready: true, reason: "#40 is open" }]]) };
  for (const preview of [false, true]) {
    const gated = pickFrom("build", { ...merging, preview, mergeLimit: 1 });
    assert.deepEqual([gated.state, gated.issue], ["idle", null]);
    assert.match(gated.reason, /^Todo roots wait while 1 roots with an open pull request wait for the merge queue, at or above merge_limit 1;/u);
  }
  assert.deepEqual(pickFrom("build", { ...merging, mergeLimit: 2 }), { state: "picked", issue: 1, reason: "Todo" });
});

// E1, E2 and E3: the run that took #10 ended once #10 left its queue, and the
// queue's next run reads the Project afresh. #10 now waits in the next queue
// or is done, so that run takes #11.
test("the next run of each queue takes #11 once #10 left that queue", () => {
  const open = (issue) => [
    issue,
    { ready: true, reason: `#${issue}'s pull request is open` },
  ];
  const after = (groups, ready = []) => ({
    classified: { groups, missingEvidence: [] },
    verdicts: new Map(ready.map(open)),
    held: new Map(),
    preview: false,
  });
  const taken = (reason) => ({ state: "picked", issue: 11, reason });
  const moving = (issue) => gateGroup(issue, "in-progress", "In Progress");
  const waiting = (issue, status) => gateGroup(issue, "eligible", status);
  const built = after([moving(10), waiting(11, "Todo")], [10]);
  assert.deepEqual(
    pickFrom("build", { ...built, mergeLimit: 3 }),
    taken("Todo"),
  );
  const merged = after([gateGroup(10, "complete", "Done"), moving(11)], [11]);
  assert.deepEqual(
    pickFrom("merge", merged),
    taken("#11's pull request is open"),
  );
  const refined = after([waiting(10, "Todo"), waiting(11, "Backlog")]);
  assert.deepEqual(
    pickFrom("refine", { ...refined, todoLimit: 8 }),
    taken("Backlog"),
  );
});

test("pick wants --todo-limit from the refine queue alone and --merge-limit from the build queue alone", (t) => {
  const cwd = scratch(t, "pbi-pick-limit-");
  const pickWith = (...args) => spawnSync(process.execPath, [PBI, "pick", ...args, `--dir=${cwd}`], { cwd, encoding: "utf8" });
  assert.match(pickWith("--queue=refine").stderr, /--todo-limit must be a whole number above 0, not undefined/u);
  assert.match(pickWith("--queue=refine", "--todo-limit=0").stderr, /--todo-limit must be a whole number above 0, not 0/u);
  assert.match(pickWith("--queue=refine", "--todo-limit=eight").stderr, /--todo-limit must be a whole number above 0, not eight/u);
  assert.match(pickWith("--queue=build", "--merge-limit=3", "--todo-limit=8").stderr, /--todo-limit is the refine queue's alone, not the build queue's/u);
  assert.match(pickWith("--queue=build").stderr, /--merge-limit must be a whole number above 0, not undefined/u);
  assert.match(pickWith("--queue=build", "--merge-limit=0").stderr, /--merge-limit must be a whole number above 0, not 0/u);
  assert.match(pickWith("--queue=merge", "--merge-limit=3").stderr, /--merge-limit is the build queue's alone, not the merge queue's/u);
  assert.match(pickWith("--queue=refine", "--todo-limit=8", "--merge-limit=3").stderr, /--merge-limit is the build queue's alone, not the refine queue's/u);
});
