// Puts a submodule's new commits on the submodule's own remote before the
// outer branch that records them goes to GitHub (#254). Git pushes only the
// outer repository, so a build that committed new art inside write-off's
// Assets published a branch whose art only its own machine held, and every
// later review or merge failed its checkout with "not our ref".
//
// The art goes onto the submodule's tracked branch as a fast-forward, a plain
// push that the art repository refuses when it would have to rewrite
// anything. A refusal stops the outer push, and the error names the folder
// and the commit. Nothing here force-pushes.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { reapHelpers, stallLimits, timeLeft } from "./time-box.mjs";

// A git hook runs with these set for the outer repository, and a call inside
// a submodule must not inherit them.
const OUTER = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY"];

function run(cwd, args) {
  const env = { ...process.env, ...stallLimits() };
  for (const name of OUTER) {
    delete env[name];
  }
  const result = spawnSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: timeLeft(),
    env,
  });
  reapHelpers(result);
  return result;
}

const said = (result) => [result.stderr, result.stdout, result.error?.message].find(Boolean)?.trim() ?? "";

function git(cwd, args) {
  const result = run(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${said(result)}`);
  }
  return result.stdout.trim();
}

const lines = (text) => text.split(/\r?\n/u).filter(Boolean);

// The submodule folders whose recorded commit changed in the commits that
// `sha` has and `remote` does not (a merge counts against each parent).
function movedPaths(repo, sha, remote) {
  const log = git(repo, ["log", "-m", "--raw", "--no-abbrev", "--format=", sha, "--not", `--remotes=${remote}`]);
  const moved = new Set();
  for (const line of lines(log)) {
    const [meta, path] = line.split("\t");
    if (meta.startsWith(":") && meta.split(" ")[1] === "160000") {
      moved.add(path);
    }
  }
  return [...moved];
}

// The commit `sha` records for `path`, or "" when `path` is no submodule in it.
function recorded(repo, sha, path) {
  const [entry] = lines(git(repo, ["ls-tree", sha, "--", path]));
  const [mode, , commit] = entry ? entry.split("\t")[0].split(" ") : [];
  return mode === "160000" ? commit : "";
}

// The branch of the submodule's remote that art goes to: the `branch` that
// `.gitmodules` sets, else the one the remote's HEAD names, else main.
// ASSUMPTION: a `branch = .` entry follows the outer branch's name, which an
// art repository does not have, so it is treated as no setting.
function artBranch(repo, folder, path) {
  const modules = join(repo, ".gitmodules");
  const paths = run(repo, ["config", "-f", modules, "--get-regexp", "^submodule\\..*\\.path$"]);
  const key = lines(paths.stdout ?? "")
    .map((line) => line.split(" "))
    .find(([, value]) => value === path)?.[0];
  const set = key ? run(repo, ["config", "-f", modules, "--get", key.replace(/\.path$/u, ".branch")]) : null;
  const named = set?.status === 0 ? set.stdout.trim() : "";
  if (named && named !== ".") {
    return named;
  }
  const head = run(folder, ["ls-remote", "--symref", "origin", "HEAD"]);
  const symref = /^ref: refs\/heads\/(\S+)\s+HEAD/mu.exec(head.stdout ?? "");
  return symref ? symref[1] : "main";
}

const onRemote = (folder, commit) =>
  git(folder, ["for-each-ref", "--contains", commit, "--format=%(refname)", "refs/remotes/origin"]) !== "";

function stopped({ path, commit, branch }, reason) {
  const head = `${path} holds the art commit ${commit}, which its remote does not have, and it cannot go to ${branch}`;
  const tail = "The branch was not pushed to GitHub, so it never points at art nobody else can fetch.";
  return new Error(`${head}: ${reason}. ${tail}`);
}

// Pushes one submodule's commit to its remote's branch, as a fast-forward,
// and reads it back. A commit the remote already holds on any branch goes
// nowhere.
function sendArt(repo, path, commit) {
  const folder = join(repo, path);
  if (!existsSync(join(folder, ".git"))) {
    return null;
  }
  // A commit this clone lacks came from the remote, or could not be checked out here.
  if (run(folder, ["cat-file", "-e", `${commit}^{commit}`]).status !== 0) {
    return null;
  }
  const fetched = run(folder, ["fetch", "-q", "origin"]);
  if (fetched.status !== 0) {
    throw stopped({ path, commit, branch: "its remote" }, `fetching its remote failed: ${said(fetched)}`);
  }
  if (onRemote(folder, commit)) {
    return null;
  }
  const branch = artBranch(repo, folder, path);
  const target = { path, commit, branch };
  const pushed = run(folder, ["push", "-q", "origin", `${commit}:refs/heads/${branch}`]);
  if (pushed.status !== 0) {
    throw stopped(target, said(pushed));
  }
  const landed = git(folder, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]).split(/\s+/u)[0];
  if (landed !== commit) {
    throw stopped(target, `its remote's ${branch} is at ${landed.slice(0, 8) || "nothing"} after the push`);
  }
  return { path, commit, branch };
}

// Before `sha` goes to `remote`: every submodule commit its new commits record
// reaches the submodule's remote. Returns what went, as `{ path, commit,
// branch }` entries. A checkout without a `.gitmodules` file has none.
export function pushSubmoduleArt(repo, sha, remote = "origin") {
  if (!existsSync(join(repo, ".gitmodules"))) {
    return [];
  }
  return movedPaths(repo, sha, remote)
    .map((path) => [path, recorded(repo, sha, path)])
    .filter(([, commit]) => commit)
    .map(([path, commit]) => sendArt(repo, path, commit))
    .filter(Boolean);
}
