import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { busyWith, reaskBusy } from "./runs.mjs";
import { heldElsewhere, worktreeBranches } from "./worktrees.mjs";

test("worktreeBranches maps each other worktree's branch to its path", () => {
  const porcelain = [
    "worktree C:/repo\nHEAD 1111\nbranch refs/heads/main",
    "worktree C:/wt/run-1\nHEAD 2222\nbranch refs/heads/codex/5-x",
    "worktree C:/wt/run-2\nHEAD 3333\ndetached",
  ].join("\n\n");
  assert.deepEqual([...worktreeBranches(`${porcelain}\n`, "C:/repo")], [["codex/5-x", "C:/wt/run-1"]]);
  assert.deepEqual([...worktreeBranches(porcelain, "C:/wt/run-1")], [["main", "C:/repo"]]);
  assert.deepEqual(
    [...worktreeBranches(porcelain)],
    [
      ["main", "C:/repo"],
      ["codex/5-x", "C:/wt/run-1"],
    ],
  );
});

// A tick runs in the repository's own checkout and has no worktree of its own
// (worker.mjs), so the checkout it runs in holds its branch like any other
// worktree, and the worker's new worktree cannot take that branch.
test("heldElsewhere counts every worktree of a real repository, the one it is read from too", (t) => {
  const repo = initRepo(t, "pbi-held-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const tree = join(scratch(t, "pbi-held-tree-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "codex/5-x", tree]);
  git(repo, ["switch", "-q", "-c", "codex/7-y"]);
  const toplevel = (cwd) => resolve(git(cwd, ["rev-parse", "--show-toplevel"]));
  const fromRepo = heldElsewhere(repo);
  assert.deepEqual([...fromRepo.keys()].sort(), ["codex/5-x", "codex/7-y"]);
  assert.equal(resolve(fromRepo.get("codex/5-x")), toplevel(tree));
  assert.equal(resolve(fromRepo.get("codex/7-y")), toplevel(repo));
  const fromTree = [...heldElsewhere(tree).keys()].sort();
  assert.deepEqual(fromTree, ["codex/5-x", "codex/7-y"]);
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

// A queue's tick ends once its worker's worktree is built, and the worker goes
// on for hours, so the next tick must find the queue at work in the worker.
test("busyWith counts a queue's live worker run, and no other queue's", () => {
  const runs = [
    { id: "me", workflow_name: "pbi-build-queue", status: "running" },
    { id: "w", workflow_name: "pbi-build-work", status: "running" },
    { id: "done", workflow_name: "pbi-build-work", status: "completed" },
    { id: "other", workflow_name: "pbi-merge-work", status: "running" },
  ];
  assert.deepEqual(
    busyWith(runs, "pbi-build-queue", "me").map(({ id }) => id),
    ["w"],
  );
  assert.deepEqual(
    busyWith(runs, "pbi-merge-queue", "me").map(({ id }) => id),
    ["other"],
  );
});

// An already-running manual build tick and dispatch plan never both sweep.
test("ordinary reask leaves a live dispatch plan alone, but not dispatch fire", (t) => {
  const before = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "build-tick";
  t.after(() => {
    if (before === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = before;
  });
  const dispatch = { id: "dispatch", workflow_name: "pbi-dispatch", status: "running" };
  const status = (node) => () => [{ ...dispatch, active_nodes: [node] }];
  assert.match(reaskBusy("pbi-build-queue", status("plan")), /dispatch plan/u);
  assert.equal(reaskBusy("pbi-build-queue", status("fire")), "");
});
