// The report node of the follow-up queue, and of the worker run it starts,
// runs after a failed preflight too (trigger_rule all_done). A run whose
// dod-guard pin failed has no pin file, and its report must still say why the
// run stopped without loading dod-guard from the owner's checkout, which a
// pinned run is meant never to read (#143).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { reportWithNoPin } from "../../archon-pbi/scripts/testing/report-run.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";

const REPORTS = [
  "archon-pbi-follow-up-queue/pbi-follow-up-queue.yaml",
  "archon-pbi-follow-up-work/pbi-follow-up-work.yaml",
];

// The report of a run folder that has no pin file and holds `files` in its
// follow-up folder.
function reportOf(t, file, files = {}) {
  const dir = scratch(t, "follow-up-report-run-");
  mkdirSync(join(dir, "follow-up"));
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, "follow-up", name), JSON.stringify(value));
  }
  return reportWithNoPin(t, file, dir);
}

for (const file of REPORTS) {
  test(`${file} reports a run that stopped before collect, with no pin file`, (t) => {
    const report = reportOf(t, file);
    assert.equal(report.state, "failed");
    assert.equal(report.reason, "collect did not finish; the run's log says why");
  });
}

test("a report with no pin file still gives what collect found and what apply did", (t) => {
  const collected = { state: "ready", count: 1, reason: "1 of the 1 due: #121 (follows #200, closed 1 days ago)" };
  const applied = { closed: [{ issue: 121, follows: "#200" }], asked: [], waiting: [], problems: [], summary: "closed #121" };
  const report = reportOf(t, REPORTS[1], { "collected.json": collected, "applied.json": applied });
  assert.deepEqual(report, { state: "ready", reason: collected.reason, ...applied });
});

test("a worker whose apply never ran says every follow-up is checked again", (t) => {
  const collected = { state: "ready", count: 1, reason: "1 of the 1 due" };
  const report = reportOf(t, REPORTS[1], { "collected.json": collected });
  assert.match(report.reason, /nothing was applied, so every follow-up is checked again on the next run/u);
  assert.deepEqual([report.closed, report.asked, report.waiting], [[], [], []]);
});
