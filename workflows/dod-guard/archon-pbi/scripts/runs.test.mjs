import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { busyWith, heldElsewhere, worktreeBranches } from "./runs.mjs";

test("worktreeBranches maps each other worktree's branch to its path", () => {
  const porcelain = [
    "worktree C:/repo\nHEAD 1111\nbranch refs/heads/main",
    "worktree C:/wt/run-1\nHEAD 2222\nbranch refs/heads/codex/5-x",
    "worktree C:/wt/run-2\nHEAD 3333\ndetached",
  ].join("\n\n");
  assert.deepEqual([...worktreeBranches(`${porcelain}\n`, "C:/repo")], [["codex/5-x", "C:/wt/run-1"]]);
  assert.deepEqual([...worktreeBranches(porcelain, "C:/wt/run-1")], [["main", "C:/repo"]]);
});

test("heldElsewhere reads a real repository's other worktrees and leaves this one out", (t) => {
  const repo = initRepo(t, "pbi-held-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const tree = join(scratch(t, "pbi-held-tree-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "codex/5-x", tree]);
  const fromRepo = heldElsewhere(repo);
  assert.deepEqual([...fromRepo.keys()], ["codex/5-x"]);
  assert.equal(resolve(fromRepo.get("codex/5-x")), resolve(git(tree, ["rev-parse", "--show-toplevel"])));
  assert.ok(!heldElsewhere(tree).has("codex/5-x"));
});

test("busyWith counts only other live runs of the same queue", () => {
  const runs = [
    { id: "me", workflow_name: "pbi-build-queue", status: "running" },
    { id: "a", workflow_name: "pbi-build-queue", status: "paused" },
    { id: "b", workflow_name: "pbi-build-queue", status: "completed" },
    { id: "c", workflow_name: "pbi-merge-queue", status: "running" },
  ];
  assert.deepEqual(
    busyWith(runs, "pbi-build-queue", "me").map(({ id }) => id),
    ["a"],
  );
});
