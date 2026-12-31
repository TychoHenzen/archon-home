// Dec 30 age sweep 9f709d06: Archon reported three direct branch-read
// failures, not prefixed by merge check failed. A read error is not proof
// of absence or permission to remove anything.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gitAnswer, isCheckError, judgeRepeats, REPEATED } from "./checks.mjs";
import { readStalePass } from "./cleanup-passes.mjs";

const REPO = "C:\\fixture repo\\dod-guard";
const BRANCHES = [
  "archon/task-pbi-build-queue-166da0cc",
  "archon/task-pbi-refine-queue-f2180db4",
  "archon/task-pbi-build-queue-3ad27ecf",
];
const errorOf = (branch) =>
  `Failed to verify local branch '${branch}' at ${REPO}: ` +
  `Command failed: git -C ${REPO} show-ref --verify --quiet refs/heads/${branch}`;

function stale(worktrees) {
  const output = { ok: true, projects: [{
    worktrees, unknownPlatform: [], containers: { errors: [] },
  }], totals: { failed: worktrees.filter(({ outcome }) => outcome === "failed").length } };
  return readStalePass({ status: 1, stdout: JSON.stringify(output), stderr: "" });
}

test("a stale sweep's direct local ref checks are unchecked and repeated checks still fail", () => {
  const pass = stale(BRANCHES.map((branchName) => ({ branchName, outcome: "failed", reason: errorOf(branchName) })));
  assert.deepEqual(pass.failed, []);
  assert.deepEqual(pass.unchecked, BRANCHES.map((branch) => ({ branch, error: errorOf(branch) })));

  const git = (cwd, args) => {
    assert.equal(cwd, undefined);
    assert.deepEqual(args.slice(0, 4), ["-C", REPO, "show-ref", "--verify"]);
    assert.ok(BRANCHES.some((branch) => args[4] === `refs/heads/${branch}`));
    return { status: 0, stdout: "hash", stderr: "" };
  };
  const answered = pass.unchecked.map((entry) => ({ ...entry, git: gitAnswer(git, entry.error) }));
  assert.ok(answered.every(({ git: answer }) => answer.startsWith("the branch exists now:")));
  const first = judgeRepeats({ stale: { ...pass, unchecked: answered } }, new Set());
  assert.deepEqual(first.report.stale.failed, []);
  assert.equal(first.report.stale.unchecked.length, 3);

  const repeated = new Set(first.seen.map(({ branch, error }) => JSON.stringify([branch, error])));
  const failedRead = () => ({ status: 128, stdout: "", stderr: "fatal: unable to read ref" });
  const uncertain = pass.unchecked.map((entry) => ({ ...entry, git: gitAnswer(failedRead, entry.error) }));
  const again = judgeRepeats({ stale: { ...pass, unchecked: uncertain } }, repeated);
  assert.equal(again.report.stale.unchecked.length, 0);
  assert.deepEqual(again.report.stale.failed, uncertain.map((entry) => ({ ...entry, note: REPEATED })));
});

test("absence is separate from the direct ref verification error and real removal failures stay failed", () => {
  const [branchName] = BRANCHES;
  const absent = stale([{ branchName, outcome: "skipped", reason: "no local branch" }]);
  assert.deepEqual(absent.failed, []);
  assert.deepEqual(absent.unchecked, []);
  assert.deepEqual(absent.skipped, [{ branch: branchName, reason: "no local branch" }]);
  const mismatched = errorOf(branchName).replace("refs/heads/" + branchName, "refs/heads/another");
  const removal = `Command failed: git -C ${REPO} worktree remove C:/checkout`;
  assert.equal(isCheckError(mismatched), false);
  assert.equal(isCheckError(removal), false);
  assert.equal(stale([{ branchName, outcome: "failed", reason: removal }]).failed.length, 1);
});
