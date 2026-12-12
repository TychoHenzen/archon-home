// The git calls that publish.mjs and branch.mjs make on an issue branch and
// on GitHub's copy of it (#111), and the trailer that marks a red test.
import { spawnSync } from "node:child_process";
import process from "node:process";

const run = (repo, args, env) =>
  spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });

// `env` is added to the environment of this one call, for a call that works
// on a scratch index (kept.mjs).
export function git(repo, args, env) {
  const result = run(repo, args, env);
  if (result.status !== 0) {
    const said = (result.stderr || result.stdout).trim();
    throw new Error(`git ${args.join(" ")} failed: ${said}`);
  }
  return result.stdout.trim();
}

// The commit a ref names, or "" when there is no such ref.
export function commitOf(repo, ref) {
  const result = run(repo, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
  return result.status === 0 ? result.stdout.trim() : "";
}

export const tracking = (branch) => `refs/remotes/origin/${branch}`;

export function count(repo, ...revisions) {
  return Number(git(repo, ["rev-list", "--count", ...revisions]));
}

// The commit GitHub's copy of `branch` is at, or "" when GitHub has none.
export function remoteHead(repo, branch) {
  const ref = `refs/heads/${branch}`;
  return git(repo, ["ls-remote", "--heads", "origin", ref]).split(/\s+/u)[0];
}

export function fetchBranch(repo, branch) {
  const spec = `+refs/heads/${branch}:${tracking(branch)}`;
  git(repo, ["fetch", "-q", "origin", spec]);
}

// A plain push, which GitHub refuses unless it fast-forwards `target`, read
// back from GitHub before it counts (working-defaults: confirm every push).
export function pushTo(repo, sha, target) {
  git(repo, ["push", "-q", "origin", `${sha}:refs/heads/${target}`]);
  const landed = remoteHead(repo, target);
  if (landed !== sha) {
    const at = landed.slice(0, 8) || "nothing";
    const want = sha.slice(0, 8);
    throw new Error(`origin/${target} is at ${at} after the push, not ${want}`);
  }
}

// The trailer that marks a red test commit. The test-first build never
// pushes one: it goes out with the change that makes it pass (tdd-cli.mjs).
export const RED_TRAILER = "Red";

// The newest commit at or below `sha` that is not a red test.
export function greenTip(repo, sha) {
  const format = `--format=%(trailers:key=${RED_TRAILER},valueonly)`;
  if (!git(repo, ["log", "-1", format, sha])) {
    return sha;
  }
  return greenTip(repo, git(repo, ["rev-parse", `${sha}^`]));
}
