import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addAssets, commitAll, git, moveAssets } from "../../archon-shared/scripts/testing.mjs";
import { pbi, taskRepo } from "./testing/pbi-run.mjs";

const done = JSON.stringify({ outcome: "done", summary: "change a" });

test("record commits the files the plan names and marks the task done", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  const result = pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "fix: change a (#3)");
  assert.equal(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).tasks[0].done, true);
});

test("record commits a move and a delete the worker already staged", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "gone.txt"), "x\n");
  commitAll(repo);
  writeFileSync(join(dir, "task-1.md"), "## Step plan: task-1\nFile: a.txt\nFile: b.txt\nFile: gone.txt\n");
  git(repo, ["mv", "a.txt", "b.txt"]);
  git(repo, ["rm", "-q", "gone.txt"]);
  const result = pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["ls-files"]), "b.txt");
});

test("record fails an attempt that touched a path the plan does not name and commits nothing", (t) => {
  const { repo, dir } = taskRepo(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const result = pbi([
    "record",
    `--dir=${dir}`,
    `--repo=${repo}`,
    "--task=task-1",
    "--model=small",
    `--result=${done}`,
  ]);
  assert.equal(JSON.parse(result.stdout).outcome, "failed");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "init");
  const next = JSON.parse(pbi(["next", `--dir=${dir}`]).stdout);
  assert.match(next.failures, /stray\.txt/u);
});

test("record drops a refused attempt's edits once a repeat makes it a plan defect", (t) => {
  const { repo, dir } = taskRepo(t);
  const record = () =>
    pbi(["record", `--dir=${dir}`, `--repo=${repo}`, "--task=task-1", "--model=small", `--result=${done}`]);
  writeFileSync(join(repo, "a.txt"), "two\n");
  writeFileSync(join(repo, "stray.txt"), "x\n");
  assert.equal(JSON.parse(record().stdout).outcome, "failed");
  const second = record();
  assert.equal(JSON.parse(second.stdout).outcome, "plan-defect", second.stderr);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "init");
  assert.equal(JSON.parse(pbi(["status", `--dir=${dir}`]).stdout).state, "plan-defect");
});

test("record puts back a submodule a refused attempt moved once a repeat makes it a plan defect", (t) => {
  const { repo, dir } = taskRepo(t);
  const assets = addAssets(t, repo);
  const recorded = git(join(repo, "Assets"), ["rev-parse", "HEAD"]);
  const record = () =>
    pbi(["record", `--dir=${dir}`, `--repo=${repo}`, "--task=task-1", "--model=small", `--result=${done}`]);
  moveAssets(repo, assets, "two\n");
  writeFileSync(join(repo, "Assets", "stray.txt"), "x\n");
  assert.equal(JSON.parse(record().stdout).outcome, "failed");
  const second = record();
  assert.equal(JSON.parse(second.stdout).outcome, "plan-defect", second.stderr);
  assert.equal(git(join(repo, "Assets"), ["rev-parse", "HEAD"]), recorded);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "add Assets");
});
