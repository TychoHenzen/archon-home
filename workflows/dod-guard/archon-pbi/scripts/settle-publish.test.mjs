// A stage that stops with commits GitHub lacks (#111): settle puts them on
// GitHub before the next stage runs, or keeps them on a kept/ branch.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { keptName, publishBranch } from "./publish.mjs";
import { check, fixture } from "./testing/pack-candidate.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";
import { BLOCKED, stoppedFix } from "./testing/settle.mjs";

const BRANCH = "codex/3-fix-the-queue";
const ODD_BRANCH = "codex/3-pack-change";
const ODD_REPOSITORY = "TychoHenzen/odd-assembly";

function guardedRecovery(t, actions = {}) {
  const run = fixture(t);
  let destination = run.base;
  let base = run.base;
  git(run.repo, ["update-ref", `refs/remotes/origin/${ODD_BRANCH}`, run.base]);
  const checked = check(run, {}, () => base);
  checked.deps.remoteHead = () => destination;
  checked.deps.fetchBranch = () => {};
  checked.deps.push = (_repo, { sha, target, confirm }) => {
    actions.beforeConfirm?.({ setBase: value => { base = value; }, setDestination: value => { destination = value; },
      setSource: value => git(run.repo, ["update-ref", `refs/heads/${target}`, value]) });
    confirm();
    actions.pushes?.push({ sha, target });
  };
  return { run, checked, actions, destination: () => destination };
}

test("recovery publication sends the exact verified branch tip once to the issue ref", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const verified = commitFile(repo, "verified.txt");
  const result = publishBranch(repo, { branch: BRANCH, issue: 3 });
  assert.deepEqual([result.sha, result.pushed, result.kept], [verified, 1, ""]);
  assert.equal(onGitHub(origin, BRANCH), verified);
});

test("Odd Assembly recovery confirms and publishes the exact verified tip once", (t) => {
  const pushes = [];
  const { run, checked } = guardedRecovery(t, { pushes });
  const result = publishBranch(run.repo, {
    branch: ODD_BRANCH, issue: 3, repository: ODD_REPOSITORY,
  }, checked.deps);
  assert.deepEqual(pushes, [{ sha: run.head, target: ODD_BRANCH }]);
  assert.deepEqual([result.sha, result.pushed, result.kept], [run.head, 1, ""]);
});

test("Odd Assembly recovery refuses changed validation pins before running tools or pushing", (t) => {
  const pushes = [];
  const { run, checked } = guardedRecovery(t, { pushes });
  writeFileSync(join(run.repo, ".github", "workflows", "ci.yml"), "changed policy\n");
  git(run.repo, ["add", ".github/workflows/ci.yml"]);
  git(run.repo, ["commit", "-qm", "Change validation pins"]);
  assert.throws(() => publishBranch(run.repo, {
    branch: ODD_BRANCH, issue: 3, repository: ODD_REPOSITORY,
  }, checked.deps), /pre-publish CI\/config/u);
  assert.deepEqual(checked.seen, []);
  assert.deepEqual(pushes, []);
});

for (const stale of [
  ["source head", ({ setSource, run }) => setSource(run.base), /local source moved/u],
  ["protected base", ({ setBase, run }) => setBase(run.head), /protected base moved/u],
  ["destination", ({ setDestination }) => setDestination("f".repeat(40)), /remote pull-request head moved/u],
]) {
  test(`Odd Assembly recovery refuses a changed ${stale[0]} before the issue push`, (t) => {
    const pushes = [];
    const state = guardedRecovery(t, { pushes, beforeConfirm: values => stale[1]({ ...values, run: state.run }) });
    assert.throws(() => publishBranch(state.run.repo, {
      branch: ODD_BRANCH, issue: 3, repository: ODD_REPOSITORY,
    }, state.checked.deps), stale[2]);
    assert.deepEqual(pushes, []);
  });
}

test("E1: a stopped stage's 3 unpushed commits reach GitHub", (t) => {
  const { repo, origin, switched } = issueBranch(t, BRANCH);
  const settle = stoppedFix(t, BRANCH);
  const names = ["one.txt", "two.txt", "three.txt"];
  const fixes = names.map((name) => commitFile(repo, name));
  const settled = settle(repo);
  assert.equal(onGitHub(origin, BRANCH), fixes[2]);
  assert.deepEqual([settled.decision, settled.blocked], ["resolve", BLOCKED]);
  const sent = `3 commits only the local ${BRANCH} held went to GitHub.`;
  assert.equal(settled.published, sent);
  git(repo, ["switch", "-q", "--detach"]);
  const next = switched();
  assert.deepEqual([next.head, next.pushed, next.kept], [fixes[2], 0, ""]);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
});

// Archon runs a step the provider's limit cut off again at the reset, from
// GitHub's copy of the branch, so its commits must be there first.
test("E1: a stage the usage limit stopped has its commits on GitHub", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const logs = scratch(t, "settle-logs-");
  const failure = { class: "quota_exhausted", evidence: "out of credits" };
  failure.resetAt = "2026-11-23T19:10:00.000Z";
  const status = { status: "failed", providerFailure: failure };
  const line = { type: "node_error", step: "root__fix" };
  line.execution = { lifecycle: status };
  writeFileSync(join(logs, "run-1.jsonl"), `${JSON.stringify(line)}\n`);
  const fix = commitFile(repo, "one.txt");
  const env = { LOG_DIR: logs, WORKFLOW_ID: "run-1" };
  const settled = stoppedFix(t, BRANCH, env)(repo);
  assert.match(settled.waiting, /^root__fix hit the provider's usage or rate/u);
  assert.equal(onGitHub(origin, BRANCH), fix);
});

test("E3 at a stop: the commits go to a kept/ branch", (t) => {
  const { repo, origin, moveOnGitHub } = issueBranch(t, BRANCH);
  const local = commitFile(repo, "local.txt");
  const remote = moveOnGitHub();
  stoppedFix(t, BRANCH)(repo);
  assert.equal(onGitHub(origin, keptName(3, local)), local);
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), local);
});
