import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { reportOf } from "./review.mjs";
import { decisionsOf } from "./testing/fakes.mjs";

test("reportOf reports a run whose nodes failed from the files they left", (t) => {
  const dir = scratch(t);
  assert.equal(reportOf(dir).state, "failed");
  writeFileSync(join(dir, "collected.json"), JSON.stringify({ state: "ready", reason: "5 runs" }));
  writeFileSync(join(dir, "decisions.json"), JSON.stringify(decisionsOf([], { findings: [{ area: "trigger", subject: "b", finding: "f", recommendation: "r" }] })));
  writeFileSync(join(dir, "applied.json"), JSON.stringify({ applied: [], refused: [], failed: [], problem: "summary is empty" }));
  const report = reportOf(dir);
  assert.match(report.reason, /apply wrote nothing: summary is empty/u);
  assert.equal(report.findings.length, 1);
});
