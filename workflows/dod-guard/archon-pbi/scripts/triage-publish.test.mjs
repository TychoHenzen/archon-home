import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { check, fixture } from "./testing/pack-candidate.mjs";
import { verifyBeforePush } from "./pack-candidate.mjs";
import { guardedTriageRunner, requireCandidateReconciliation, selectionOf } from "./triage-publish.mjs";

const head = "a".repeat(40);
const target = "codex/75-board-gates";
const record = { head, target };
const args = ["push", "origin", `${head}:refs/heads/${target}`];

test("the preserved local candidate requires evidence bound to that candidate and merge", () => {
  const candidate = "b".repeat(40);
  const state = { mergeSha: head };
  assert.doesNotThrow(() => requireCandidateReconciliation(state, ""));
  assert.throws(() => requireCandidateReconciliation(state, candidate), /must be reconciled/u);
  state.localCandidateReconciliation = {
    candidate, merge: head, disposition: "incorporated",
    evidence: "Integrated spawn capture and verified all four shots.",
  };
  assert.doesNotThrow(() => requireCandidateReconciliation(state, candidate));
  assert.throws(
    () => requireCandidateReconciliation({ ...state, mergeSha: candidate }, candidate), /must be reconciled/u,
  );
  assert.throws(() => requireCandidateReconciliation(state, "c".repeat(40)), /must be reconciled/u);
});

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

test("native triage confirms the real Odd Assembly guard immediately before its one exact push", (t) => {
  const run = fixture(t);
  const checked = check(run);
  const selection = {
    repository: "TychoHenzen/odd-assembly",
    head: run.head,
    target,
    sourceRef: "HEAD",
    sourceTip: run.head,
  };
  const receipt = verifyBeforePush(run.repo, selection, checked.deps);
  const calls = [];
  const publish = guardedTriageRunner(args => calls.push(args), selection, receipt);
  publish(["push", "origin", `${run.head}:refs/heads/${target}`]);
  assert.deepEqual(calls, [["push", "origin", `${run.head}:refs/heads/${target}`]]);
});

test("native triage refuses a changed source at guard confirmation without an issue push", (t) => {
  const run = fixture(t);
  const checked = check(run);
  const selection = {
    repository: "TychoHenzen/odd-assembly",
    head: run.head,
    target,
    sourceRef: "HEAD",
    sourceTip: run.head,
  };
  const receipt = verifyBeforePush(run.repo, selection, checked.deps);
  git(run.repo, ["update-ref", "HEAD", run.base]);
  const calls = [];
  const publish = guardedTriageRunner(args => calls.push(args), selection, receipt);
  assert.throws(
    () => publish(["push", "origin", `${run.head}:refs/heads/${target}`]),
    /local source moved/u,
  );
  assert.deepEqual(calls, []);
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
