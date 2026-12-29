import { test } from "node:test";
import assert from "node:assert/strict";
import { draftForRepair } from "./repair-draft.mjs";

const repository = "owner/repo";
const expected = { repository, number: 12, branch: "codex/5-repair", sha: "a".repeat(40) };
const ready = {
  state: "OPEN", number: 12, node_id: "PR_12", draft: false,
  base: { ref: "main", repo: { full_name: repository, default_branch: "main" } },
  head: { repo: { full_name: repository }, ref: expected.branch, sha: expected.sha },
};
const draft = { ...ready, draft: true };

test("only converts the selected ready PR once and verifies the draft", () => {
  const reads = [ready, draft];
  const converted = [];
  draftForRepair(expected, () => reads.shift(), id => converted.push(id));
  assert.deepEqual(converted, [ready.node_id]);
  assert.equal(reads.length, 0);
});

test("does not mutate an already-draft PR", () => {
  draftForRepair(expected, () => draft, () => assert.fail("converted draft"));
});

test("refuses a moved, closed, forked or alternate-base PR before conversion", () => {
  for (const pr of [
    { ...ready, state: "CLOSED" },
    { ...ready, base: { ...ready.base, ref: "release" } },
    { ...ready, head: { ...ready.head, sha: "b".repeat(40) } },
    { ...ready, head: { ...ready.head, repo: { full_name: "fork/repo" } } },
  ]) {
    assert.throws(() => draftForRepair(expected, () => pr, () => assert.fail("unsafe conversion")), /Cannot verify/u);
  }
});

test("does not retry or report success for a conversion without verified readback", () => {
  let called = 0;
  assert.throws(() => draftForRepair(expected, () => ready, () => {
    called++;
    throw new Error("transport uncertain");
  }), /Conversion to draft not verified/u);
  assert.equal(called, 1);
});

test("refuses a head move during conversion", () => {
  const reads = [ready, { ...draft, head: { ...draft.head, sha: "b".repeat(40) } }];
  assert.throws(() => draftForRepair(expected, () => reads.shift(), () => {}), /Cannot verify/u);
});
