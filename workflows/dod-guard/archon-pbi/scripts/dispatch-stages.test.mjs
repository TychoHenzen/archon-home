import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { chosenStages, inputOf, stageBindings, STAGES, triggersFolder } from "./dispatch-stages.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));

function put(dir, id, workflow, cwd, { interval = 900, inputs = {} } = {}) {
  const file = join(dir, `${id}.json`);
  const schedule = interval === null ? {} : { schedule: { intervalSeconds: interval } };
  const launch = { cwd, workflowName: workflow, inputs, isolation: { kind: "default" } };
  writeFileSync(file, JSON.stringify({ version: 1, binding: { bindingId: id, launch }, ...schedule }));
  return file;
}

test("stageBindings finds this checkout's stages in the order they start in", (t) => {
  const dir = scratch(t);
  const here = process.cwd();
  put(dir, "r-refine", "pbi-refine-queue", here, { interval: 1800 });
  put(dir, "r-merge", "pbi-merge-queue", here, { inputs: { flow: "spec" } });
  put(dir, "r-cleanup", "worktree-cleanup", here, { interval: 21600 });
  const found = stageBindings(dir, here);
  assert.deepEqual(found.map(({ name }) => name), ["merge", "refine", "cleanup"]);
  assert.equal(found[0].file, join(dir, "r-merge.json"));
  assert.equal(found[0].intervalSeconds, 900);
  assert.deepEqual(found[0].inputs, { flow: "spec" });
  assert.equal(found[1].gate, "pick");
  assert.equal(found[2].gate, "interval");
});

test("stageBindings passes over other checkouts, workflows that are no stage and files that do not read", (t) => {
  const dir = scratch(t);
  const here = process.cwd();
  put(dir, "other", "pbi-merge-queue", join(here, "elsewhere"));
  put(dir, "ask", "pbi-ask", here);
  put(dir, "self", "pbi-dispatch", here);
  writeFileSync(join(dir, "broken.json"), "{ not json");
  writeFileSync(join(dir, "notes.txt"), "not a binding");
  assert.deepEqual(stageBindings(dir, here), []);
  assert.deepEqual(stageBindings(join(dir, "missing"), here), []);
});

test("stageBindings takes a folder spelled with the other slash and another case as the same folder", (t) => {
  const dir = scratch(t);
  const here = process.cwd();
  put(dir, "r-merge", "pbi-merge-queue", here.toUpperCase().replaceAll("\\", "/"));
  assert.equal(stageBindings(dir, here.toLowerCase()).length, process.platform === "win32" ? 1 : 0);
});

test("stageBindings refuses two bindings of one stage in one checkout", (t) => {
  const dir = scratch(t);
  const here = process.cwd();
  put(dir, "a-merge", "pbi-merge-queue", here);
  put(dir, "b-merge", "pbi-merge-queue", here);
  assert.throws(() => stageBindings(dir, here), /both start the merge stage/u);
});

test("a binding with no schedule has no interval", (t) => {
  const dir = scratch(t);
  put(dir, "r-metrics", "pbi-metrics", process.cwd(), { interval: null });
  assert.equal(stageBindings(dir, process.cwd())[0].intervalSeconds, null);
});

test("chosenStages takes every stage with no list, and the listed ones with a list", () => {
  const found = ["merge", "build", "refine"].map((name) => ({ name }));
  assert.equal(chosenStages(found, ""), found);
  assert.deepEqual(chosenStages(found, "refine, merge").map(({ name }) => name), ["merge", "refine"]);
  assert.deepEqual(chosenStages(found, "build").map(({ name }) => name), ["build"]);
});

test("chosenStages names a stage that does not exist, and one this checkout has no binding for", () => {
  const found = [{ name: "merge" }];
  assert.throws(() => chosenStages(found, "merge nope"), /no stage is named nope/u);
  assert.throws(() => chosenStages(found, "merge, build"), /no binding .* build stage/u);
});

test("every stage names a workflow file the pack has", () => {
  for (const { name, workflow } of STAGES) {
    assert.ok(existsSync(join(PACK, `archon-${workflow}`, `${workflow}.yaml`)), name);
  }
});

test("inputOf prefers the binding's value and otherwise reads the workflow's default", () => {
  const merge = { workflow: "pbi-build-queue", inputs: { merge_limit: 5 } };
  assert.equal(inputOf(merge, "merge_limit", PACK), "5");
  assert.equal(inputOf({ workflow: "pbi-build-queue", inputs: {} }, "merge_limit", PACK), "3");
  assert.equal(inputOf({ workflow: "pbi-refine-queue", inputs: {} }, "todo_limit", PACK), "8");
  const refine = { workflow: "pbi-refine-queue", inputs: {} };
  assert.throws(() => inputOf(refine, "no_such_input", PACK), /declares no default/u);
});

test("the queues that take a limit name an input their workflow declares", () => {
  for (const stage of STAGES.filter(({ limit }) => limit)) {
    assert.match(inputOf({ ...stage, inputs: {} }, stage.limit, PACK), /^\d+$/u, stage.name);
  }
});

test("triggersFolder is ARCHON_HOME's triggers folder, or the home folder's .archon", () => {
  assert.equal(triggersFolder({ ARCHON_HOME: join("x", "home") }), join("x", "home", "triggers"));
  assert.match(triggersFolder({}), /\.archon[\\/]triggers$/u);
});
