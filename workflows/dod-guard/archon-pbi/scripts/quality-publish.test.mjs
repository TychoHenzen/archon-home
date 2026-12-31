import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { verifyBeforePush } from "./pack-candidate.mjs";
import { ToolExitError } from "./pack-candidate-tools.mjs";
import { CandidateQualityFailure } from "./pack-quality-failure.mjs";
import { publishPlain } from "./plain-publish.mjs";
import { check, fixture } from "./testing/pack-candidate.mjs";
import { BRANCH, REPO, rejected } from "./quality-settle.test-support.mjs";

test("only exact pinned gate exit 1 is classified, generic and pack errors stay failures", (t) => {
  const run = fixture(t);
  const reject = new ToolExitError("quality-pr-gate: 1 new finding(s) block this pull request", 1);
  const checked = check(run, { quality: () => { throw reject; } });
  const selection = { head: run.head, target: "codex/3-pack-change", trustedHead: run.base };
  const deps = { ...checked.deps, remoteHead: () => run.base };
  assert.throws(() => verifyBeforePush(run.repo, selection, deps), (error) => {
    assert.ok(error instanceof CandidateQualityFailure);
    assert.deepEqual([error.head, error.base, error.remote, error.branch],
      [run.head, run.base, run.base, selection.target]);
    return true;
  });
  const pack = check(run, { refresh: () => { throw reject; } });
  assert.throws(pack.call, (error) => error === reject);
  const generic = new Error("network failure");
  const tool = check(run, { quality: () => { throw generic; } });
  assert.throws(tool.call, (error) => error === generic);
  const crashed = new ToolExitError("node module not found", 1);
  const crash = check(run, { quality: () => { throw crashed; } });
  assert.throws(crash.call, (error) => error === crashed);
  const unavailable = new ToolExitError("quality-pr-gate: infrastructure", 2);
  const failed = check(run, { quality: () => { throw unavailable; } });
  assert.throws(failed.call, (error) => error === unavailable);
});

test("plain finish uses exact guarded publisher for Odd, never ordinary publication", (t) => {
  const run = rejected(t);
  const calls = [];
  const refusal = new Error("pinned gate still rejects");
  const deps = { remoteHead: () => run.base, checked: (_repo, selection) => {
    calls.push(selection); throw refusal;
  }, ordinary: () => assert.fail("no ordinary push") };
  assert.throws(() => publishPlain(run.repo, { branch: BRANCH, repository: REPO }, deps), (e) => e === refusal);
  assert.deepEqual(calls, [{ head: run.head, target: BRANCH, repository: REPO, trustedHead: run.base,
    sourceRef: `refs/heads/${BRANCH}`, sourceTip: run.head }]);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), run.base);
});
