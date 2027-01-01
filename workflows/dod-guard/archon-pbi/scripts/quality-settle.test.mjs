import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { resumeBranch } from "./issue-branch.mjs";
import { CandidateQualityFailure, localQualityRepair } from "./pack-quality-failure.mjs";
import { settleCommand } from "./pbi-settle.mjs";
import { reroutesLeft } from "./resolve.mjs";
import { BRANCH, REPO, GATE_REFUSAL, frozenStep, rejected } from "./quality-settle.test-support.mjs";

test("E1: exact frozen #65 stop reaches bounded resolver with original reason and pinned quality evidence", (t) => {
  const run = rejected(t);
  const frozen = frozenStep(t);
  const result = settleCommand({ ...frozen, queue: "build", repository: REPO, repo: run.repo }, {
    publish: () => { throw run.failure; }, repair: run.repair,
  });
  assert.equal(result.code, 0);
  const out = JSON.parse(result.out);
  assert.equal(out.decision, "resolve");
  assert.equal(out.reroutes_left, "2");
  assert.equal(out.step.summary, frozen.joined.implement.summary);
  assert.equal(out.step.question, frozen.joined.implement.question);
  assert.ok(out.step.blocked.includes(frozen.joined.implement.blocked));
  assert.ok(out.step.blocked.includes(GATE_REFUSAL));
  assert.match(out.published, /No issue-branch push made/u);
  assert.deepEqual(JSON.parse(readFileSync(frozen.history, "utf8")), [out.step]);
  assert.deepEqual(JSON.parse(readFileSync(join(frozen.dir, "settled.json"), "utf8")), out);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.head);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), run.base);
  assert.equal(reroutesLeft([{ issue: 65 }, { issue: 65 }], 65, "next-ticket"), 0);
});

test("E2: same-run plain resume preserves the exact clean rejected descendant without push or reset", (t) => {
  const run = rejected(t);
  const note = resumeBranch(run.repo, { branch: BRANCH, issue: 65, keep: true }, {
    publish: () => { throw run.failure; }, repair: run.repair,
  });
  assert.match(note, new RegExp(run.head, "u"));
  assert.match(note, /No issue-branch push made/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.head);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), run.base);
});

test("generic, stale, dirty or mismatched branch failure does not authorize local repair", (t) => {
  const run = rejected(t);
  const options = { branch: BRANCH, issue: 65, repository: REPO, failure: run.failure };
  assert.equal(localQualityRepair(run.repo, { ...options, failure: new Error("network") }, run.remote), false);
  assert.equal(localQualityRepair(run.repo, { ...options, issue: 66 }, run.remote), false);
  assert.equal(localQualityRepair(run.repo, options, { ...run.remote, remoteHead: () => run.head }), false);
  assert.equal(localQualityRepair(run.repo, options, { ...run.remote, liveHead: () => run.head }), false);
  writeFileSync(join(run.repo, "dirty.txt"), "retain this\n");
  assert.equal(localQualityRepair(run.repo, options, run.remote), false);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), run.base);
});

test("a diverged remote cannot be treated as a repairable local descendant", (t) => {
  const run = rejected(t);
  const diverged = run.moveOnGitHub();
  git(run.repo, ["fetch", "-q", run.origin, `refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`]);
  const failure = new CandidateQualityFailure(new Error(GATE_REFUSAL), {
    head: run.head, base: run.base, branch: BRANCH, remote: diverged,
  });
  const done = localQualityRepair(run.repo, { branch: BRANCH, issue: 65, repository: REPO, failure }, {
    ...run.remote, remoteHead: () => diverged,
  });
  assert.equal(done, false);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.head);
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), diverged);
});

test("a nonplain stopped build does not gain a local quality repair path", (t) => {
  const run = rejected(t);
  const frozen = frozenStep(t);
  frozen.joined.pick.build = "tdd";
  writeFileSync(frozen.step, JSON.stringify(frozen.joined));
  const dep = { publish: () => { throw run.failure; }, repair: () => assert.fail("nonplain cannot retain") };
  assert.throws(() => settleCommand({ ...frozen, queue: "build", repository: REPO, repo: run.repo }, dep),
    (error) => error === run.failure);
});
