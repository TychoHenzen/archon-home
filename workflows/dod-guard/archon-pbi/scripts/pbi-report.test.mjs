// The report node of the build, refine and merge queues, and of the worker
// runs they start, runs after a failed preflight too (trigger_rule all_done).
// A run whose dod-guard pin failed has no pin file, and its report must still
// say why the run stopped without loading dod-guard from the owner's checkout,
// which a pinned run is meant never to read (#143).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { reportWithNoPin } from "./testing/report-run.mjs";

const REPORTS = ["build", "refine", "merge"].flatMap((name) => [
  `archon-pbi-${name}-queue/pbi-${name}-queue.yaml`,
  `archon-pbi-${name}-work/pbi-${name}-work.yaml`,
]);

// The report of a run folder that has no pin file and, when `roots` is given,
// the roots its close recorded.
function reportOf(t, file, roots) {
  const dir = scratch(t, "pbi-report-run-");
  if (roots) {
    mkdirSync(join(dir, "pbi"));
    writeFileSync(join(dir, "pbi", "roots.json"), JSON.stringify(roots));
  }
  return reportWithNoPin(t, file, dir);
}

for (const file of REPORTS) {
  test(`E1: ${file} reports a run that took no root, with no pin file and no load from the owner's dod-guard`, (t) => {
    assert.deepEqual(reportOf(t, file), {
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
  assert.deepEqual(reportOf(t, REPORTS[0], [closed]), { state: "held", issue: 7, reason, roots: [7] });
});

test("a failed close is distinct from a hold even if the run picked a root", (t) => {
  const close = { state: "picked", issue: 7, reason: "release failed", problem: "release failed" };
  assert.equal(reportOf(t, REPORTS[1], [close]).state, "failed");
});
