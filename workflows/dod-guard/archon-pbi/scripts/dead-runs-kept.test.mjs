// #214: a worker run that died a fourth time is abandoned, and Archon then
// removes its worktree with every edit no commit records. The sweep first keeps
// those edits on a pushed kept/ branch, as a stopped stage's are kept (#88).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { keptName } from "./publish.mjs";
import { gaveUp, row, sweeper } from "./testing/dead-runs.mjs";
import { deadWorktree, keptOnGitHub, RUN, spent } from "./testing/dead-worktree.mjs";

test("E1: a run with its resumes spent has its unsaved edits on a kept/ branch before it is abandoned", (t) => {
  const { origin, worktree, head } = deadWorktree(t);
  const seenAtAbandon = [];
  const sweeping = sweeper(t, [row(RUN, { worktree })], { during: () => seenAtAbandon.push(...keptOnGitHub(origin)) });
  spent(sweeping);
  assert.deepEqual(sweeping.abandoned, []);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  const [kept] = keptOnGitHub(origin);
  assert.deepEqual(seenAtAbandon, [kept]);
  const sha = git(origin, ["rev-parse", kept]);
  assert.equal(kept, keptName(3, sha));
  assert.equal(git(origin, ["rev-parse", `${sha}^`]), head);
  assert.deepEqual(
    git(origin, ["diff", "--name-only", head, sha]).split(/\r?\n/u),
    ["a.txt", "b.txt", "new.txt"],
  );
  assert.equal(git(origin, ["show", `${sha}:new.txt`]), "half done");
  const said = sweeping.logged.at(-1);
  const at = `${sha.slice(0, 12)} on ${kept}`;
  assert.match(said, new RegExp(`was abandoned; its 3 unsaved files are kept as ${at}\\n$`, "u"));
  assert.equal(git(worktree, ["status", "--porcelain"]), "");
});

test("E2: a save that fails still abandons the run, and the log names the files that were lost", (t) => {
  const { repo, origin, worktree } = deadWorktree(t);
  git(repo, ["remote", "set-url", "origin", join(scratch(t), "gone.git")]);
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  assert.deepEqual(keptOnGitHub(origin), []);
  const said = sweeping.logged.at(-1);
  assert.match(said, /was abandoned; its edits could not be saved \(git push .* failed: /u);
  assert.match(said, /, so 3 unsaved files are lost with the worktree: a\.txt, b\.txt, new\.txt\n$/u);
});

test("E2: a long list of lost files gives the count and the first 10 paths", (t) => {
  const { repo, worktree } = deadWorktree(t, { edit: false });
  for (let index = 1; index <= 12; index += 1) {
    writeFileSync(join(worktree, `f${String(index).padStart(2, "0")}.txt`), "x\n");
  }
  git(repo, ["remote", "set-url", "origin", join(scratch(t), "gone.git")]);
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  sweeping.sweep();
  const said = sweeping.logged.at(-1);
  assert.match(said, /so 12 unsaved files are lost with the worktree: f01\.txt, .*, f10\.txt and 2 more\n$/u);
  assert.doesNotMatch(said, /f11\.txt/u);
});

test("E1: a worktree on no issue's branch has its edits kept on a branch named for the kept commit", (t) => {
  const { origin, worktree, head } = deadWorktree(t);
  git(worktree, ["switch", "-q", "--detach"]);
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  sweeping.sweep();
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  const [kept] = keptOnGitHub(origin);
  const sha = git(origin, ["rev-parse", kept]);
  assert.equal(kept, `kept/${sha.slice(0, 12)}`);
  assert.equal(git(origin, ["rev-parse", `${sha}^`]), head);
  const subject = git(origin, ["log", "-1", "--format=%s", sha]);
  assert.equal(subject, "Keep the unfinished work after pbi-build-work stopped");
  const at = `${sha.slice(0, 12)} on ${kept}`;
  assert.match(sweeping.logged.at(-1), new RegExp(`its 3 unsaved files are kept as ${at}\\n$`, "u"));
});
