// Fixtures the archon-* script tests share: a temporary directory removed
// after the test, git calls that fail the test on a non-zero exit, an
// initialised repository with a fixed identity and no line-ending rewrites,
// and an `Assets` submodule whose checkout a test can move.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

export function scratch(t, prefix = "archon-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  // Windows lets go of a folder a moment after the process in it has ended.
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

export function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

export function initRepo(t, prefix) {
  const repo = scratch(t, prefix);
  git(repo, ["init", "-q"]);
  git(repo, ["config", "core.autocrlf", "false"]);
  git(repo, ["config", "user.name", "t"]);
  git(repo, ["config", "user.email", "t@example.invalid"]);
  return repo;
}

export function commitAll(repo, message = "init") {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
}

// Lets git clone a local folder as a submodule, which it refuses by default.
// The setting goes through the environment, so every git the test starts
// inherits it, including the ones the scripts under test start themselves.
// It is added after any GIT_CONFIG_* entries already there, and only once.
function allowLocalSubmodules(t) {
  const count = Number(process.env.GIT_CONFIG_COUNT ?? 0);
  for (let index = 0; index < count; index += 1) {
    if (process.env[`GIT_CONFIG_KEY_${index}`] === "protocol.file.allow") {
      return;
    }
  }
  const setting = {
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "protocol.file.allow",
    [`GIT_CONFIG_VALUE_${count}`]: "always",
  };
  const saved = Object.keys(setting).map((key) => [key, process.env[key]]);
  Object.assign(process.env, setting);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

// Adds an `Assets` submodule to `repo` and commits it. The submodule's
// origin is a second repository with one commit, which the test can add
// commits to; the function returns that origin's folder.
export function addAssets(t, repo) {
  allowLocalSubmodules(t);
  const assets = initRepo(t, "assets-");
  writeFileSync(join(assets, "a.txt"), "one\n");
  commitAll(assets);
  git(repo, ["submodule", "add", "-q", assets, "Assets"]);
  commitAll(repo, "add Assets");
  return assets;
}

// Commits a new version of a.txt in the submodule's origin and moves
// `repo`'s Assets checkout to it, without committing anything in `repo`.
export function moveAssets(repo, assets, text) {
  writeFileSync(join(assets, "a.txt"), text);
  commitAll(assets, `a.txt says ${text.trim()}`);
  const sha = git(assets, ["rev-parse", "HEAD"]);
  git(join(repo, "Assets"), ["fetch", "-q"]);
  git(join(repo, "Assets"), ["checkout", "-q", sha]);
  return sha;
}

// Adds an `Assets` submodule to `repo` whose origin is a bare repository, so a
// test can push to it, and commits it. `main` is the branch the submodule
// tracks. Returns `{ art, seed, main }`: the bare repository, a clone of it
// that can move its `main`, and that branch's name.
export function addArt(t, repo) {
  allowLocalSubmodules(t);
  const holder = scratch(t, "art-");
  const art = join(holder, "art.git");
  git(holder, ["init", "-q", "--bare", "art.git"]);
  const seed = initRepo(t, "art-seed-");
  writeFileSync(join(seed, "a.txt"), "one\n");
  commitAll(seed);
  const main = git(seed, ["branch", "--show-current"]);
  git(seed, ["remote", "add", "origin", art]);
  git(seed, ["push", "-q", "origin", main]);
  git(art, ["symbolic-ref", "HEAD", `refs/heads/${main}`]);
  git(repo, ["submodule", "add", "-q", "-b", main, art, "Assets"]);
  commitAll(repo, "add Assets");
  return { art, seed, main };
}

// Commits new art inside `repo`'s Assets, which only that clone holds, and
// returns the commit. The outer repository is left for the caller to commit.
export function commitArt(repo, text) {
  const assets = join(repo, "Assets");
  writeFileSync(join(assets, "a.txt"), text);
  git(assets, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-am", `art ${text.trim()}`]);
  return git(assets, ["rev-parse", "HEAD"]);
}
