import assert from "node:assert/strict";
import { test } from "node:test";
import { guardedTriageRunner, selectionOf } from "./triage-publish.mjs";

const head = "a".repeat(40);
const target = "codex/75-board-gates";
const record = { head, target };
const args = ["push", "origin", `${head}:refs/heads/${target}`];

test("native triage only writes the exact validated head/ref, and also checks retries", () => {
  const calls = [];
  let fresh = true;
  const receipt = { confirm() { if (!fresh) throw new Error("base moved"); } };
  const git = guardedTriageRunner(args => calls.push(args), record, receipt);
  assert.throws(() => git(["push", "origin", `${"b".repeat(40)}:refs/heads/${target}`]), /different/u);
  assert.throws(() => git(["push", "backup", args[2]]), /different/u);
  assert.equal(calls.length, 0);
  git(args);
  fresh = false;
  assert.throws(() => git(args), /base moved/u);
  assert.equal(calls.length, 1);
});

test("non-Odd native push remains untouched", () => {
  const calls = [];
  const original = args => calls.push(args);
  const wrapped = guardedTriageRunner(original, record, undefined);
  assert.equal(wrapped, original);
  wrapped(args);
  assert.deepEqual(calls, [args]);
});

test("triage refuses a state bound to another pull request, issue, or repository before validation", () => {
  const state = {
    repository: "TychoHenzen/odd-assembly", pullNumber: 75, branch: target,
    mergeSha: head, trustedHead: "b".repeat(40), recordedBase: "c".repeat(40),
  };
  const inputs = { repository: state.repository, pull: "75", issue: "75" };
  assert.deepEqual(selectionOf(state, inputs), {
    repository: state.repository, head, target, trustedHead: state.trustedHead,
    recordedBase: state.recordedBase, sourceRef: "HEAD", sourceTip: head,
  });
  for (const mismatch of [
    { ...inputs, repository: "TychoHenzen/other" },
    { ...inputs, pull: "76" },
    { ...inputs, issue: "76" },
  ]) {
    assert.throws(() => selectionOf(state, mismatch), /must match this workflow/u);
  }
});
