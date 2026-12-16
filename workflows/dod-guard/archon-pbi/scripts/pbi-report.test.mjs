// The report node of the build, refine and merge queues, and of the worker
// runs they start, runs after a failed preflight too (trigger_rule all_done).
// A run whose dod-guard pin failed has no pin file, and its report must still
// say why the run stopped without loading dod-guard from the owner's checkout,
// which a pinned run is meant never to read (#143).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PIN_FILE } from "../../archon-shared/scripts/dod-guard-copy.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { OWNER_CHECKOUT, watchLoads } from "../../archon-shared/scripts/testing/watch-loads.mjs";
import { runNode } from "./testing/nodes.mjs";

const REPORTS = ["build", "refine", "merge"].flatMap((name) => [
  `archon-pbi-${name}-queue/pbi-${name}-queue.yaml`,
  `archon-pbi-${name}-work/pbi-${name}-work.yaml`,
]);

// Runs the workflow's report node on a run folder that has no pin file, and
// returns what it printed. It fails the test when the node loads any module
// from the owner's dod-guard checkout.
function reportWithNoPin(t, file, roots) {
  const dir = scratch(t, "pbi-report-run-");
  if (roots) {
    mkdirSync(join(dir, "pbi"));
    writeFileSync(join(dir, "pbi", "roots.json"), JSON.stringify(roots));
  }
  const watch = watchLoads(t, OWNER_CHECKOUT);
  const ran = runNode({ file, id: "report", substitutions: {}, dir, env: watch.env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(join(dir, PIN_FILE)), false, "the run has no pin file");
  assert.deepEqual(watch.loaded(), [], `${file}: its report loaded dod-guard from the owner's checkout`);
  return JSON.parse(ran.stdout);
}

for (const file of REPORTS) {
  test(`E1: ${file} reports a run that took no root, with no pin file and no load from the owner's dod-guard`, (t) => {
    assert.deepEqual(reportWithNoPin(t, file), {
      state: "none",
      issue: null,
      reason: "the run took no root; its log says why",
      roots: [],
    });
  });
}

test("E1: a report with no pin file still gives the reason the run closed its root", (t) => {
  const reason = "#7 is held: its step failed";
  const closed = { state: "picked", issue: 7, reason, parked: true, steps: [] };
  const report = reportWithNoPin(t, REPORTS[0], [closed]);
  assert.deepEqual(report, { state: "picked", issue: 7, reason, roots: [7] });
});
