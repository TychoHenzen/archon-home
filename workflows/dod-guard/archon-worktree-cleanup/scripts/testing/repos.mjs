// Real git repositories the worktree-cleanup tests share: a superproject with
// an Assets submodule, and linked worktrees of it as Archon builds them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { git, scratch } from "../../../archon-shared/scripts/testing.mjs";

// Local submodule URLs need the file protocol, and commits need an identity.
// Importing this module sets them for the whole test process.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "protocol.file.allow",
  GIT_CONFIG_VALUE_0: "always",
  GIT_CONFIG_KEY_1: "core.autocrlf",
  GIT_CONFIG_VALUE_1: "false",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
});

// A superproject whose Assets submodule comes from a bare remote, as a Godot
// project keeps its assets.
export function project(t) {
  const root = scratch(t, "wt-cleanup-");
  const sub = join(root, "sub");
  mkdirSync(sub);
  git(sub, ["init", "-q", "-b", "main"]);
  writeFileSync(join(sub, "a.txt"), "a\n");
  git(sub, ["add", "-A"]);
  git(sub, ["commit", "-q", "-m", "sub"]);
  const remote = join(root, "sub.git");
  git(root, ["clone", "-q", "--bare", sub, remote]);
  const repo = join(root, "super");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["submodule", "add", "-q", remote, "Assets"]);
  writeFileSync(join(repo, "x.txt"), "x\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "super"]);
  return { root, repo };
}

// A linked worktree with its submodules initialized, as Archon creates one.
export function worktree({ root, repo }, branch) {
  const path = join(root, branch);
  git(repo, ["worktree", "add", "-q", "-b", branch, path]);
  git(path, ["submodule", "update", "-q", "--init", "--recursive"]);
  return { branch, repo, path };
}

// A submodule commit that exists only in this worktree, recorded by the
// superproject so the worktree itself is clean.
export function commitOnNoRemote({ path }) {
  const assets = join(path, "Assets");
  writeFileSync(join(assets, "b.txt"), "b\n");
  git(assets, ["add", "-A"]);
  git(assets, ["commit", "-q", "-m", "local only"]);
  git(path, ["add", "Assets"]);
  git(path, ["commit", "-q", "-m", "bump"]);
}
