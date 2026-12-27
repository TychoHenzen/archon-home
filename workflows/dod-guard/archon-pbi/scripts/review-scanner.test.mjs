import assert from "node:assert/strict";
import { test } from "node:test";
import { alignScannerQuestions } from "./review-scanner.mjs";

const violations = [
  { id: "S6", file: "mv.py", line: 1, rule: "file-length", message: "file is 203 lines" },
  { id: "S7", file: "mv.py", line: 69, rule: "line-length", message: "121 chars" },
  { id: "S8", file: "other.py", line: 2, rule: "line-length", message: "128 chars" },
];
const check = (...scanner) => ({ id: "R7", lens: "review-pr-reliability", scanner });

test("a scanner question includes the omitted rule and its evidence before judging", () => {
  const question = check("S7");
  alignScannerQuestions([{ slot: "file:mv.py", questions: [question] }], violations);
  assert.deepEqual(question.scanner, ["S6", "S7"]);
  assert.match(question.question, /S6 L1 file-length: file is 203 lines/);
  assert.match(question.question, /S7 L69 line-length: 121 chars/);
});

test("the source gets the scanner question and the generated file still gets reviewed", () => {
  const feature = { id: "F1", question: "Which quests changed?" };
  const source = { slot: "file:mv.py", questions: [feature] };
  const output = { slot: "file:mv.snbt", questions: [check("S6", "S7")] };
  alignScannerQuestions([output, source], violations);
  assert.equal(source.questions[0], feature);
  assert.deepEqual(source.questions[1].files, ["mv.py"]);
  assert.equal(source.questions[1].id, "R7");
  assert.deepEqual(output.questions[0].files, ["mv.snbt", "mv.py"]);
  assert.equal(output.questions[0].scanner, undefined);
});

test("leave unknown ids and mixed files for the validator to refuse", () => {
  for (const question of [check("S7", "S8"), check("S7", "unknown")]) {
    const plan = [{ slot: "file:mv.py", questions: [question] }];
    const original = structuredClone(plan);
    alignScannerQuestions(plan, violations);
    assert.deepEqual(plan, original);
  }
});
