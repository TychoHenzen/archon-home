import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { pushChecked } from "./pack-candidate.mjs";
import { check, fixture } from "./testing/pack-candidate.mjs";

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

test("candidate workflow or validation config drift stops before running either tool", (t) => {
  const run = fixture(t);
  appendFileSync(join(run.repo, ".github", "workflows", "ci.yml"), "# Candidate changes CI\n");
  git(run.repo, ["commit", "-qam", "Changed CI"]);
  run.head = git(run.repo, ["rev-parse", "HEAD"]);
  const checked = check(run);
  assert.throws(checked.call, /changes pre-publish CI\/config:[\s\S]*ci\.yml/u);
  assert.deepEqual(checked.seen, []);
});
