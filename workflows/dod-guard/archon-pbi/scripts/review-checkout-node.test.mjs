import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { quoted, runNode } from "./testing/nodes.mjs";
import { issueBranch, onGitHub } from "./testing/origin.mjs";

// Archived #336's root__pick from 12c4c5e6 chose this PR and branch. The
// rendered checkout omitted the repository and called repos//pulls/367.
const repository = "TychoHenzen/archon-home";
const branch = "codex/336-daily-review-loses-the-whole-digest-when-collection-h";
const selected = {
  "$pick.output.branch": quoted(branch),
  "$pick.output.issue": "336",
  "$pick.output.owner": quoted("review-pr"),
  "$pick.output.pull_request": "367",
};

function checkout(run, repo, env) {
  return runNode({
    file: "archon-pbi-step/pbi-step.yaml", id: "checkout", dir: run.dir, cwd: run.repo,
    substitutions: { ...selected, "$INPUTS.repository": quoted(repo) }, env,
  });
}

test("archived first-review checkout renders the selected repository and verifies its actual local remote head", (t) => {
  const run = issueBranch(t, branch);
  const head = onGitHub(run.origin, branch);
  git(run.repo, ["switch", "-q", run.base]);
  const pull = { state: "open", head: { repo: { full_name: repository }, ref: branch, sha: head } };
  const gh = fakeGh(run.dir, [[`repos/${repository}/pulls/367`, JSON.stringify(pull)]]);
  const result = checkout(run, repository, gh.env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(gh.calls().map(({ args }) => args), [["api", `repos/${repository}/pulls/367`]]);
  assert.equal(JSON.parse(result.stdout).head, head);
  assert.equal(git(run.repo, ["branch", "--show-current"]), branch);
  assert.equal(onGitHub(run.origin, branch), head);
});

test("rendered checkout fails closed on empty or malformed repository without GitHub or branch switching", (t) => {
  const run = issueBranch(t, branch);
  const head = onGitHub(run.origin, branch);
  git(run.repo, ["switch", "-q", run.base]);
  const gh = fakeGh(run.dir);
  for (const repo of ["", "owner/repo/extra", "owner/.."]) {
    const result = checkout(run, repo, gh.env);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Expected selected review repository owner\/name/u);
  }
  assert.deepEqual(gh.calls(), []);
  assert.equal(git(run.repo, ["branch", "--show-current"]), run.base);
  assert.equal(onGitHub(run.origin, branch), head);
});
