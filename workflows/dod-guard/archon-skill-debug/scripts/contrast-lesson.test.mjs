// E4 and E5: a comparison writes at most one lesson, with all four parts,
// and a lesson resting only on confounded rows is not written.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contrast } from "./debug.mjs";
import { paired, problemsOf, whatDiffered } from "./testing/comparison.mjs";
import { LESSON, ROWS } from "./testing/rows.mjs";

const PARTS = {
  cue: "a cue, the kind of situation it applies to",
  change: "the change to make",
  component: "the component the change concerns",
  evidence: "evidence citing the rows behind it",
  confidence: "a confidence",
};

test("E4: a lesson on confounded rows alone is not written, and why", (t) => {
  const lesson = { ...LESSON, component: "model", evidence: ["r1"] };
  const dir = paired(t, { rows: ROWS, lessons: [lesson] });
  const report = contrast({ dir });
  assert.equal(whatDiffered(report).length, 3);
  const why =
    "No lesson was written, because every row behind it is confounded: " +
    "r1 (model).";
  assert.ok(report.includes(why), report);
  assert.doesNotMatch(report, /- Cue:/);
  assert.equal(readFileSync(join(dir, "contrast.md"), "utf8"), report);
});

test("E5: a second lesson is rejected by name", (t) => {
  const twice = { rows: ROWS, lessons: [LESSON, LESSON] };
  assert.deepEqual(problemsOf(t, twice), [
    "the comparison wrote 2 lessons; a comparison writes at most one lesson",
  ]);
});

test("E5: a lesson missing one of its parts is rejected naming it", (t) => {
  for (const [part, meaning] of Object.entries(PARTS)) {
    const lesson = { ...LESSON, [part]: part === "evidence" ? [] : "" };
    assert.deepEqual(
      problemsOf(t, { rows: ROWS, lessons: [lesson] }),
      [`the lesson has no ${part}: ${meaning}`],
      part,
    );
  }
});

test("E5: a lesson citing a row the comparison lacks is rejected", (t) => {
  const lesson = { ...LESSON, evidence: ["r9"] };
  assert.deepEqual(problemsOf(t, { rows: ROWS, lessons: [lesson] }), [
    `the lesson's evidence cites row "r9", ` +
      "which the comparison does not have",
  ]);
});

test("E5: a valid lesson shows all four parts", (t) => {
  const dir = paired(t, { rows: ROWS, lessons: [LESSON] });
  const shown = [
    "- Cue: A stage that writes to GitHub, then declares.",
    "- Change (the stage's brief): Read the text back before declaring.",
    "- Evidence: rows r1, r2",
    "- Confidence: medium",
  ].join("\n");
  const report = contrast({ dir });
  assert.ok(report.includes(shown), report);
});

test("a comparison without lessons says it proposed none", (t) => {
  const report = contrast({ dir: paired(t, { rows: ROWS }) });
  assert.match(report, /The comparison proposed no lesson\./);
});
