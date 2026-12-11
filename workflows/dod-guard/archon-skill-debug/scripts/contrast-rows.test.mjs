// E3: the contrast step rejects a comparison whose row breaks the format,
// naming each problem, and shows valid rows one table row per component.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast, VERDICTS } from "./debug.mjs";
import { paired, problemsOf, whatDiffered } from "./testing/comparison.mjs";
import { LESSON, ROWS } from "./testing/rows.mjs";

const FOUR = "helped, hurt, no observed effect, confounded";

test("E3: a verdict outside the four rejects the comparison by name", (t) => {
  const maybe = { ...ROWS[1], verdict: "maybe" };
  assert.deepEqual(problemsOf(t, { rows: [ROWS[0], maybe] }), [
    `row r2 (the stage's brief) has verdict "maybe", which is not one of: ` +
      FOUR,
  ]);
  assert.equal(VERDICTS.join(", "), FOUR);
});

test("a row citing a step its run does not have is rejected", (t) => {
  const cite = (where) => problemsOf(t, { rows: [{ ...ROWS[0], where }] });
  assert.deepEqual(cite("run 2 steps 5-9"), [
    "row r1 (model) cites steps 5-9 of run 2, which has 6",
  ]);
  // A cite in any case is checked, not only the first.
  assert.deepEqual(cite("run 1 steps 2-3, Run 2 steps 9-9"), [
    "row r1 (model) cites steps 9-9 of run 2, which has 6",
  ]);
  // A word that ends in "run" is no cite.
  assert.deepEqual(cite("rerun 1 step 2"), [
    'row r1 (model) cites no "run <k> steps <a>-<b>"',
  ]);
});

test("a cite in sentence case is accepted", (t) => {
  const row = { ...ROWS[0], where: "Run 1 steps 2-3" };
  const report = contrast({ dir: paired(t, { rows: [row] }) });
  assert.equal(whatDiffered(report).length, 1);
});

test("a second row for one component is rejected", (t) => {
  const model = { ...ROWS[1], component: "Model" };
  assert.deepEqual(problemsOf(t, { rows: [ROWS[0], model] }), [
    'row r2 (Model) is a second row for component "Model"; ' +
      "a comparison writes one row per component",
  ]);
});

test("a null row beside a lesson is rejected by name", (t) => {
  const comparison = { rows: [ROWS[0], null], lessons: [LESSON] };
  const problems = problemsOf(t, comparison);
  assert.ok(
    problems.includes("row 2 has a missing, malformed or repeated id"),
    problems.join("\n"),
  );
  assert.ok(
    problems.includes(
      `the lesson's evidence cites row "r2", ` +
        "which the comparison does not have",
    ),
    problems.join("\n"),
  );
});

test("E3: valid rows show as one table row per component", (t) => {
  const report = contrast({ dir: paired(t, { rows: ROWS }) });
  assert.deepEqual(whatDiffered(report), [
    "| r1 | model | Run 2 ran on another model. | " +
      "Run 2 skipped the readback. | run 1 steps 2-3, run 2 steps 4-6 | " +
      "confounded |",
    "| r2 | the stage's brief | Run 2 used an older brief. | " +
      "Run 2 never read the issue back. | run 2 step 5 | hurt |",
    "| r3 | the issue's text | Different issues. | " +
      "Both read the issue first. | run 1 step 1, run 2 step 1 | " +
      "no observed effect |",
  ]);
});
