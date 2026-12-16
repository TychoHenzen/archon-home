import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { changedPaths, inPlaceProblem } from "./checkout.mjs";

test("inPlaceProblem refuses the main checkout and accepts a linked worktree", (t) => {
  const repo = initRepo(t, "pbi-place-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const dirsOf = (cwd) => ({
    repo: cwd,
    gitDir: git(cwd, ["rev-parse", "--absolute-git-dir"]),
    commonDir: git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  });
  assert.match(inPlaceProblem(dirsOf(repo)), /start it with --branch <name>/u);
  const tree = join(scratch(t, "pbi-tree-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "run", tree]);
  assert.equal(inPlaceProblem(dirsOf(tree)), "");
});

test("changedPaths reports both sides of a staged rename and each untracked file", (t) => {
  const repo = initRepo(t, "pbi-paths-");
  writeFileSync(join(repo, "old.txt"), "same\n");
  commitAll(repo);
  git(repo, ["mv", "old.txt", "new.txt"]);
  writeFileSync(join(repo, "loose.txt"), "x\n");
  assert.deepEqual(changedPaths(repo).sort(), ["loose.txt", "new.txt", "old.txt"]);
});
