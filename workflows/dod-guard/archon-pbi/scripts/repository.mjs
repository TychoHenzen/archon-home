// The GitHub repository a run's checkout belongs to, and whether the token
// the run uses can read it and push to it. pbi.mjs runs these checks before
// a queue takes work.
import { execFileSync, spawnSync } from "node:child_process";
import {
  outlastedRetries,
  retryingReads,
} from "../../archon-shared/scripts/gh-read.mjs";
import { timeoutFor } from "./deadline.mjs";

const firstLineOf = (result) =>
  result.stderr?.trim().split("\n")[0] ||
  result.error?.message ||
  `exit ${result.status}`;
const remotesOf = (repo, deadline) =>
  execFileSync("git", ["remote"], { cwd: repo, encoding: "utf8", timeout: timeoutFor(deadline) || undefined })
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

// The checkout's GitHub repository as owner/name. A view that still failed on
// every try with a failure that passes on its own, GitHub's server answering
// 502, 503 or 504 or a network failure, says so: GitHub never answered
// whether the token can read the repository, so the token is not blamed.
// `spawn` and `retry` are the tests' seams.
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
  const what = `gh read the repository behind ${repo}'s remote`;
  const outlasted = outlastedRetries(view, what, `gh repo view: ${said}`);
  if (outlasted) {
    throw new Error(outlasted);
  }
  const remotes = remotesOf(repo);
  throw new Error(repositoryProblem({ repo, remotes, said }));
}

// The lines by which a remote refuses the token: HTTP 401 or 403, or GitHub's
// own words for a refusal.
const REFUSALS = [
  /\bHTTP(?:\/[\d.]+)?\s+40[13]\b/u,
  /returned error:\s*40[13]\b/u,
  /Permission to \S.* denied/u,
  /Authentication failed/iu,
];

// Why a failed trial push failed, in git's own words. git prints its warnings
// first, such as the one for an unreadable ~/.gitconfig, so the quote is its
// first line that is not a warning. Only a refusal by the remote blames the
// token. Any other failure still stops the run, because the run's later pushes
// would fail the same way.
export function pushFailure(remote, probe) {
  const lines = String(probe.stderr ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const said =
    lines.find((line) => !line.startsWith("warning:")) ??
    lines[0] ??
    probe.error?.message;
  const failed =
    `cannot push to ${remote} ` +
    `(git push --dry-run: ${said ?? `exit ${probe.status}`})`;
  if (lines.some((line) => REFUSALS.some((refusal) => refusal.test(line)))) {
    return (
      `the GitHub token this run uses ${failed}; give that token write ` +
      "access to the repository's contents"
    );
  }
  return (
    `this run ${failed}; git's output shows no refusal of the token, ` +
    "so the failure came from git on this machine or the network, not from " +
    "the token's access"
  );
}

// A token that can read but not push lets a run interview, file and implement,
// and then fail at its first push. A dry-run push asks the remote for write
// access and changes nothing there. `env` is the tests' seam.
export function pushProblem(repo, { env = process.env, deadline = null } = {}) {
  const remotes = remotesOf(repo, deadline);
  timeoutFor(deadline);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const target = "HEAD:refs/heads/archon-preflight-probe";
  const probe = spawnSync(
    "git",
    ["push", "--dry-run", "--quiet", remote, target],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      timeout: timeoutFor(deadline) || undefined,
    },
  );
  if (probe.error?.code === "ETIMEDOUT") throw probe.error;
  if (probe.status !== 0) return pushFailure(remote, probe);
  timeoutFor(deadline);
  return "";
}
