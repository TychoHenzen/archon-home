import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { checkedHead } from "./checked-head.mjs";
import { check, fixture } from "./testing/pack-candidate.mjs";

const repository = "TychoHenzen/odd-assembly";
const issue = "3";

function selected(run, mode = "push") {
  git(run.repo, ["branch", "-m", "codex/3-pack-change", "codex/3-checked-head"]);
  return { issue, mode, repository };
}

test("repair push confirms the exact checked head once at its issue ref", (t) => {
  const run = fixture(t);
  const checked = check(run);
  const pushes = [];
  checked.deps.push = (_repo, { sha, target, confirm }) => {
    confirm();
    pushes.push({ sha, target });
  };
  assert.equal(checkedHead(run.repo, selected(run), checked.deps), run.head);
  assert.deepEqual(pushes, [{ sha: run.head, target: "codex/3-checked-head" }]);
});

test("repair refuses a source that moves after validation without pushing", (t) => {
  const run = fixture(t);
  const checked = check(run, {
    quality: () => git(run.repo, ["update-ref", "refs/heads/codex/3-checked-head", run.base]),
  });
  let pushes = 0;
  checked.deps.push = (_repo, { confirm }) => {
    confirm();
    pushes++;
  };
  assert.throws(() => checkedHead(run.repo, selected(run), checked.deps), /local source moved/u);
  assert.equal(pushes, 0);
});

test("repair refuses a protected base that moves after validation without pushing", (t) => {
  const run = fixture(t);
  let live = run.base;
  const checked = check(run, {}, () => live);
  let pushes = 0;
  checked.deps.push = (_repo, { confirm }) => {
    live = run.head;
    confirm();
    pushes++;
  };
  assert.throws(() => checkedHead(run.repo, selected(run), checked.deps), /protected base moved/u);
  assert.equal(pushes, 0);
});

test("repair refuses changed validation pins before running validators or pushing", (t) => {
  const run = fixture(t);
  git(run.repo, ["update-ref", "refs/heads/codex/3-pack-change", run.head]);
  appendFileSync(`${run.repo}/.github/workflows/ci.yml`, "# changed validation pin\n");
  git(run.repo, ["add", ".github/workflows/ci.yml"]);
  git(run.repo, ["commit", "-qm", "Change validation pins"]);
  run.head = git(run.repo, ["rev-parse", "HEAD"]);
  const checked = check(run);
  let pushes = 0;
  checked.deps.push = () => { pushes++; };
  assert.throws(() => checkedHead(run.repo, selected(run), checked.deps), /pre-publish CI\/config/u);
  assert.equal(pushes, 0);
});
