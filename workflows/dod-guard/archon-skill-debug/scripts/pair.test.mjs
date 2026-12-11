// E1: the contrastive mode picks a stage's newest clean and newest rework
// run from a stand-in archon.db, pulls both traces and starts nothing.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contrast, stageRuns } from "./debug.mjs";
import { archonDb } from "./testing/archon-db.mjs";
import { ROWS } from "./testing/rows.mjs";
import { E1, pairE1 } from "./testing/refine-runs.mjs";

const brief = (run) => [run.k, run.kind, run.issue, run.session];

test("E1: the stage's runs carry their issue and outcome", (t) => {
  const runs = stageRuns({ db: archonDb(t, E1), stage: "refine-spec" });
  assert.deepEqual(
    runs.map((run) => [run.issue, run.session, run.outcome]),
    [
      [44, "s44", "advanced"],
      [45, "s45a", "blocked"],
      [45, "s45b", "advanced"],
      [50, "s50", "advanced"],
    ],
  );
});

test("E1: pair takes the newest clean and rework run, starting none", (t) => {
  const { db, before, dir, shown } = pairE1(t);
  assert.deepEqual(shown.split("\n"), [
    "run 1, clean: issue #50 in o/r, pbi-refine-queue run run-d, " +
      "model-of-s50, 4 steps",
    "run 2, rework: issue #45 in o/r, pbi-refine-queue run run-a, " +
      "model-of-s45a, 6 steps",
  ]);
  const read = (file) => readFileSync(join(dir, file), "utf8");
  const { runs } = JSON.parse(read("pair.json"));
  assert.deepEqual(runs.map(brief), [
    [1, "clean", 50, "s50"],
    [2, "rework", 45, "s45a"],
  ]);
  assert.deepEqual(
    runs.map((run) => run.ranAgainAt ?? null),
    [null, "2026-12-01 11:00:00"],
  );
  assert.match(read("trace-1.txt"), /run 1 \(clean\)[\s\S]*echo s50 step 3/);
  assert.match(read("trace-2.txt"), /run 2 \(rework\)[\s\S]*s45a step 5/);
  // Starts no run: the database is byte for byte what it was.
  assert.deepEqual(readFileSync(db), before);
});

test("E1: the report shows each run's model and archon.db's spend", (t) => {
  const { dir } = pairE1(t);
  const comparison = JSON.stringify({ rows: [ROWS[0]] });
  writeFileSync(join(dir, "contrast.json"), comparison);
  const report = contrast({ dir });
  assert.match(report, /No run of the stage was started/);
  const spend =
    "\\$0\\.8278 \\| input 799589, output 12310, " +
    "cacheRead 734232, cacheWrite 54251 \\| 19";
  const row = (run, model) =>
    new RegExp(`\\| ${run} \\| .* \\| ${model} \\| ${spend} \\|`);
  const clean = "1 \\| clean \\| #50 \\| pbi-refine-queue run-d";
  assert.match(report, row(clean, "model-of-s50"));
  const rework =
    "2 \\| rework \\| #45, ran again 2026-12-01 11:00 \\| " +
    "pbi-refine-queue run-a";
  assert.match(report, row(rework, "model-of-s45a"));
});

test("a clean run whose transcript is gone gives way to an older one", (t) => {
  const { shown } = pairE1(t, { s44: 2, s45a: 5 });
  assert.match(shown, /^run 1, clean: issue #44 /m);
});
