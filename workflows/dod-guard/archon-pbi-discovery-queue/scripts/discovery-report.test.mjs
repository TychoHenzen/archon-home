// The report node of the discovery queue, and of the worker run it starts,
// runs after a failed preflight too (trigger_rule all_done). A run whose
// dod-guard pin failed has no pin file, and its report must still say why the
// run stopped without loading dod-guard from the owner's checkout, which a
// pinned run is meant never to read (#143).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runNode } from "../../archon-pbi/scripts/testing/nodes.mjs";
import { PIN_FILE } from "../../archon-shared/scripts/dod-guard-copy.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { OWNER_CHECKOUT, watchLoads } from "../../archon-shared/scripts/testing/watch-loads.mjs";

const REPORTS = [
  "archon-pbi-discovery-queue/pbi-discovery-queue.yaml",
  "archon-pbi-discovery-work/pbi-discovery-work.yaml",
];

// Runs the workflow's report node on a run folder that has no pin file, with
// `files` in its discovery folder, and returns what it printed. It fails the
// test when the node loads any module from the owner's dod-guard checkout.
function reportWithNoPin(t, file, files = {}) {
  const dir = scratch(t, "discovery-report-run-");
  mkdirSync(join(dir, "discovery"));
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, "discovery", name), JSON.stringify(value));
  }
  const watch = watchLoads(t, OWNER_CHECKOUT);
  const ran = runNode({ file, id: "report", substitutions: {}, dir, env: watch.env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(join(dir, PIN_FILE)), false, "the run has no pin file");
  assert.deepEqual(watch.loaded(), [], `${file}: its report loaded dod-guard from the owner's checkout`);
  return JSON.parse(ran.stdout);
}

for (const file of REPORTS) {
  test(`E1: ${file} reports a run that stopped before collect, with no pin file and no load from the owner's dod-guard`, (t) => {
    const report = reportWithNoPin(t, file);
    assert.equal(report.state, "failed");
    assert.equal(report.reason, "collect did not finish; the run's log says why");
  });
}

test("E1: a report with no pin file still gives what collect found and what apply did", (t) => {
  const collected = { state: "ready", count: 2, reason: "2 of the 2 waiting" };
  const applied = { filed: [{ key: "a", issue: 9 }], tracked: [], dropped: [], summary: "filed one" };
  const report = reportWithNoPin(t, REPORTS[0], { "collected.json": collected, "applied.json": applied });
  assert.deepEqual(report, { state: "ready", reason: collected.reason, ...applied });
});
