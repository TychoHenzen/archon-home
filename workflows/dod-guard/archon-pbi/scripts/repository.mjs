// The GitHub repository a run's checkout belongs to, and whether the token
// the run uses can read it and push to it. pbi.mjs runs these checks before
// a queue takes work.
import { execFileSync, spawnSync } from "node:child_process";
import {
  retryingReads,
  serverFailed,
  serverFailure,
} from "../../archon-shared/scripts/gh-read.mjs";

const firstLineOf = (result) =>
  result.stderr?.trim().split("\n")[0] ||
  result.error?.message ||
  `exit ${result.status}`;
const remotesOf = (repo) =>
  execFileSync("git", ["remote"], { cwd: repo, encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean);

// gh names the repository from the checkout's remotes. With no remote there is
// nowhere to deliver to; with one that gh cannot read, the GitHub token the run
// uses lacks access, and Archon hands its runs the GH_TOKEN from its .env.
export function repositoryProblem({ repo, remotes, said }) {
  if (remotes.length === 0) {
    return (
      `${repo} has no git remote, so it is not a checkout of a GitHub ` +
      "repository; start the run from a checkout of the repository the " +
      "work belongs to"
    );
  }
  return (
    `gh cannot read the repository behind ${repo}'s remote ` +
    `(gh repo view: ${said}); the GitHub token this run uses, GH_TOKEN ` +
    "when it is set, needs access to that repository"
  );
}

// The checkout's GitHub repository as owner/name. A view that GitHub's server
// still failed with 502, 503 or 504 after the retries says so: GitHub never
// answered whether the token can read the repository, so the token is not
// blamed. `spawn` and `retry` are the tests' seams.
export function repositoryOf(repo, { spawn = spawnSync, ...retry } = {}) {
  const args = ["repo", "view", "--json", "nameWithOwner"];
  const read = retryingReads(spawn, retry);
  const view = read("gh", [...args, "--jq", ".nameWithOwner"], {
    cwd: repo,
    encoding: "utf8",
  });
  if (view.status === 0) {
    return view.stdout.trim();
  }
  const said = firstLineOf(view);
  const status = serverFailure(view);
  if (status) {
    const what = `gh read the repository behind ${repo}'s remote`;
    throw new Error(serverFailed(status, what, `gh repo view: ${said}`));
  }
  const remotes = remotesOf(repo);
  throw new Error(repositoryProblem({ repo, remotes, said }));
}

// A token that can read but not push lets a run interview, file and implement,
// and then fail at its first push. A dry-run push asks the remote for write
// access and changes nothing there.
export function pushProblem(repo) {
  const remotes = remotesOf(repo);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const target = "HEAD:refs/heads/archon-preflight-probe";
  const probe = spawnSync(
    "git",
    ["push", "--dry-run", "--quiet", remote, target],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    },
  );
  if (probe.status === 0) {
    return "";
  }
  return (
    `the GitHub token this run uses cannot push to ${remote} ` +
    `(git push --dry-run: ${firstLineOf(probe)}); give that token write ` +
    "access to the repository's contents"
  );
}
