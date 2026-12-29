// A stage that stops with commits GitHub lacks (#111): settle puts them on
// GitHub before the next stage runs, or keeps them on a kept/ branch.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { keptName, publishBranch } from "./publish.mjs";
import { commitFile, issueBranch, onGitHub } from "./testing/origin.mjs";
import { BLOCKED, stoppedFix } from "./testing/settle.mjs";

const BRANCH = "codex/3-fix-the-queue";

test("recovery publication sends the exact verified branch tip once to the issue ref", (t) => {
  const { repo, origin } = issueBranch(t, BRANCH);
  const verified = commitFile(repo, "verified.txt");
  const result = publishBranch(repo, { branch: BRANCH, issue: 3 });
  assert.deepEqual([result.sha, result.pushed, result.kept], [verified, 1, ""]);
  assert.equal(onGitHub(origin, BRANCH), verified);
});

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
