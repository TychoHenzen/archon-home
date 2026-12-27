import assert from "node:assert/strict";
import { test } from "node:test";
import { alignScannerQuestions, settleScanner } from "./review-scanner.mjs";

const violations = [
  { id: "S6", file: "mv.py", line: 1, rule: "file-length", message: "file is 203 lines" },
  { id: "S7", file: "mv.py", line: 69, rule: "line-length", message: "121 chars" },
  { id: "S8", file: "other.py", line: 2, rule: "line-length", message: "128 chars" },
];
const check = (...scanner) => ({ id: "R7", lens: "review-pr-reliability", scanner });

test("a scanner question includes the omitted rule and its evidence before judging", () => {
  const question = check("S7");
  const repairs = alignScannerQuestions([{ slot: "file:mv.py", questions: [question] }], violations);
  assert.deepEqual(question.scanner, ["S6", "S7"]);
  assert.match(question.question, /S6 L1 file-length: file is 203 lines/);
  assert.match(question.question, /S7 L69 line-length: 121 chars/);
  assert.deepEqual(repairs, ["question R7 now lists every violation of mv.py"]);
});

test("the source gets the scanner question and the generated file still gets reviewed", () => {
  const feature = { id: "F1", question: "Which quests changed?" };
  const source = { slot: "file:mv.py", questions: [feature] };
  const output = { slot: "file:mv.snbt", questions: [check("S6", "S7")] };
  const repairs = alignScannerQuestions([output, source], violations);
  assert.equal(source.questions[0], feature);
  assert.deepEqual(source.questions[1].files, ["mv.py"]);
  assert.equal(source.questions[1].id, "R7");
  assert.deepEqual(output.questions[0].files, ["mv.snbt", "mv.py"]);
  assert.equal(output.questions[0].scanner, undefined);
  assert.deepEqual(repairs, ["question R7 moved to file:mv.py, the file of its violations"]);
});

test("leave unknown ids and mixed files for the validator to refuse", () => {
  for (const question of [check("S7", "S8"), check("S7", "unknown")]) {
    const plan = [{ slot: "file:mv.py", questions: [question] }];
    const original = structuredClone(plan);
    assert.deepEqual(alignScannerQuestions(plan, violations), []);
    assert.deepEqual(plan, original);
  }
});

test("a plan of the wrong shape passes through for the validator to name", () => {
  const entries = [
    null,
    { slot: 3, questions: [check("S6")] },
    { slot: "file:mv.py" },
    { slot: "file:other.py", questions: [null, { id: "X", scanner: "S8" }] },
  ];
  for (const plan of [{ plan: 1 }, null, entries]) {
    const original = structuredClone(plan);
    assert.deepEqual(alignScannerQuestions(plan, violations), []);
    assert.deepEqual(plan, original);
  }
  assert.deepEqual(settleScanner({ plan: 1 }, violations), []);
});

test("the last round cuts a scanner list down to what the check accepts and drops no violation", () => {
  const plan = [
    { slot: "file:mv.py", questions: [check("S8", "S6"), { id: "D2", scanner: ["S7"] }, { id: "F1" }] },
    { slot: "criterion:1", questions: [{ id: "R1", scanner: ["S8"] }] },
    { slot: "file:other.py", questions: [{ id: "H1", scanner: "S8" }] },
  ];
  const repairs = settleScanner(plan, violations);
  const [first, second, third] = plan[0].questions;
  assert.deepEqual(first.scanner, ["S6", "S7"], "the file's one check lists all of its violations");
  assert.match(first.question, /S6 L1 file-length: file is 203 lines; S7 L69 line-length: 121 chars/);
  assert.deepEqual([second, third], [{ id: "D2" }, { id: "F1" }], "a slot's second check loses its list");
  assert.deepEqual(plan[1].questions, [{ id: "R1" }], "a criterion slot checks no violation");
  assert.deepEqual(plan[2].questions, [{ id: "H1" }], "a list that is not a list of ids comes off");
  assert.equal(repairs.length, 4);
  assert.match(repairs[0], /question R7 lost the scanner ids of other files/u);
});

test("the last round leaves a scanner check that is already right as the planner wrote it", () => {
  const right = { id: "R7", question: "Does each finding hold?", scanner: ["S7", "S6"] };
  assert.deepEqual(settleScanner([{ slot: "file:mv.py", questions: [right] }], violations), []);
  assert.deepEqual(right, { id: "R7", question: "Does each finding hold?", scanner: ["S7", "S6"] });
});
