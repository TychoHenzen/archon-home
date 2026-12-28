import assert from "node:assert/strict";
import { test } from "node:test";
import { answerList, batchAnswers, normalizeRulingPaths } from "./review-answers.mjs";

test("accept only a plain array or a PowerShell envelope with its matching count", () => {
  const value = [{ id: "R1" }, { id: "R2" }];
  assert.equal(answerList(value), value);
  assert.equal(answerList({ value, Count: 2 }), value);
  assert.throws(() => answerList({ value, Count: 3 }), /JSON array/);
  assert.throws(() => answerList({ value, Count: 2, other: true }), /JSON array/);
  assert.throws(() => answerList({ answers: value }), /JSON array/);
});

test("repair a file label only when the question and its citation agree", () => {
  const answer = { id: "D4", slot: "file:tests.py", status: "answered", path: "mv.py", line: 185, fact: "gate" };
  const byId = new Map([["D4", answer]]);
  const batch = (slot) => batchAnswers([{ id: "D4", slot }], byId);
  assert.deepEqual(batch("file:mv.py"), [{ ...answer, slot: "file:mv.py" }]);
  assert.deepEqual(batch("file:other.py"), [answer]);
  assert.deepEqual(batch("criterion:1"), [answer]);
  assert.deepEqual(batchAnswers([{ id: "missing", slot: "file:mv.py" }], byId), []);
});

test("correct only the file prefix of a ruling and keep its evidence", () => {
  const result = { rulings: [{ slot: "file/scripts/test.py", evidence: "recipe" }, { slot: "criterion:1" }] };
  normalizeRulingPaths(result);
  assert.deepEqual(result.rulings, [{ slot: "file:scripts/test.py", evidence: "recipe" }, { slot: "criterion:1" }]);
});
