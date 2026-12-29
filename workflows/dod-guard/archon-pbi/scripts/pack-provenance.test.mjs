import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { pushChecked } from "./pack-candidate.mjs";
import { guardedTriageRunner } from "./triage-publish.mjs";
import { assertRemoteHead } from "./pack-provenance.mjs";
import { check, fixture } from "./testing/pack-candidate.mjs";
import { commitFile } from "./testing/origin.mjs";

const target = "codex/3-pack-change";
const repository = "TychoHenzen/odd-assembly";

test("base moving after publication preparation causes zero actual writes", (t) => {
  const run = fixture(t);
  let live = run.base;
  let writes = 0;
  const { deps } = check(run, {}, () => live);
  deps.push = (_repo, { confirm }) => {
    live = run.head;
    confirm();
    writes++;
  };
  assert.throws(() => pushChecked(run.repo, { repository, head: run.head, target }, deps), /base moved/u);
  assert.equal(writes, 0);
});

test("local branch moving after preparation causes zero actual writes", (t) => {
  const run = fixture(t);
  let writes = 0;
  const { deps } = check(run);
  deps.push = (_repo, { confirm }) => {
    git(run.repo, ["update-ref", `refs/heads/${target}`, run.base]);
    confirm();
    writes++;
  };
  const selection = { repository, head: run.head, target, sourceRef: `refs/heads/${target}`, sourceTip: run.head };
  assert.throws(() => pushChecked(run.repo, selection, deps), /local source moved/u);
  assert.equal(writes, 0);
});

test("a pull-request destination that moves before publish confirmation causes zero actual writes", (t) => {
  const run = fixture(t);
  const target = "codex/3-pack-change";
  const origin = run.origin;
  git(run.repo, ["remote", "set-url", "origin", origin]);
  git(run.repo, ["push", "-q", "origin", `${run.base}:refs/heads/${target}`]);
  const trustedHead = git(run.repo, ["ls-remote", "origin", `refs/heads/${target}`]).split(/\s+/u)[0];
  const moved = scratch(t, "moved-destination-");
  git(moved, ["clone", "-q", "--branch", target, origin, "."]);
  git(moved, ["config", "user.name", "test"]);
  git(moved, ["config", "user.email", "test@example.invalid"]);
  const advanced = commitFile(moved, "remote.txt", "remote moved\n");
  git(moved, ["push", "-q", "origin", `${advanced}:refs/heads/${target}`]);
  let writes = 0;
  const publish = guardedTriageRunner(() => { writes++; }, { head: run.head, target }, {
    confirm: () => assertRemoteHead(run.repo, { target, trustedHead }),
  });
  assert.throws(
    () => publish(["push", "origin", `${run.head}:refs/heads/${target}`]),
    /remote pull-request head moved/u,
  );
  assert.equal(writes, 0);
});

test("candidate workflow or validation config drift stops before running either tool", (t) => {
  const run = fixture(t);
  appendFileSync(join(run.repo, ".github", "workflows", "ci.yml"), "# Candidate changes CI\n");
  git(run.repo, ["commit", "-qam", "Changed CI"]);
  run.head = git(run.repo, ["rev-parse", "HEAD"]);
  const checked = check(run);
  assert.throws(checked.call, /changes pre-publish CI\/config:[\s\S]*ci\.yml/u);
  assert.deepEqual(checked.seen, []);
});
