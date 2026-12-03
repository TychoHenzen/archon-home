// What both spec builds share (spec.mjs says which root takes which): the
// test-first build (tdd-cli.mjs) and the plain build (plain-cli.mjs) each
// start on a clean checkout, claim the issue, check out its codex/ branch and
// end with that branch pushed. A stopped run's branch is resumed, never
// recreated, so a second run goes on from the commits the first one pushed.
import { spawnSync } from "node:child_process";
import { ghJson, inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { runProcess } from "./discoveries.mjs";
import { changedPaths } from "./pbi.mjs";

export function git(repo, args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout.trim();
}

export function someOf(paths, count = 5) {
  const listed = paths.slice(0, count).join(", ");
  return paths.length > count ? `${listed} and ${paths.length - count} more` : listed;
}

export function issueNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue must be an issue number, not ${value}`);
  }
  return number;
}

// Pushes the checkout's head to the branch and checks origin holds it.
// Returns the head.
export function pushed(repo, branch) {
  git(repo, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
  const remote = git(repo, ["ls-remote", "--heads", "origin", branch]).split(/\s+/u)[0] ?? "";
  const head = git(repo, ["rev-parse", "HEAD"]);
  if (remote !== head) {
    throw new Error(`origin/${branch} is at ${remote.slice(0, 8) || "nothing"} after the push, not ${head.slice(0, 8)}`);
  }
  return head;
}

// codex/<n>-<slug>, as next-ticket's "Prepare and start" names a branch: under
// 64 characters, the slug lowercase ASCII from the title.
export function branchName(issue, title) {
  const prefix = `codex/${issue}-`;
  const slug = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const room = 63 - prefix.length;
  return `${prefix}${slug.slice(0, room).replace(/-+$/u, "") || "spec"}`;
}

function branchFor(repo, { repository, number, title }) {
  git(repo, ["fetch", "-q", "origin"]);
  const heads = git(repo, ["ls-remote", "--heads", "origin", `codex/${number}-*`])
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split("\t")[1].replace("refs/heads/", ""));
  if (heads.length > 1) {
    throw new Error(`#${number} has several branches on origin: ${heads.join(", ")}`);
  }
  const base = ghJson(runProcess, ["repo", "view", repository, "--json", "defaultBranchRef"], "the default branch")
    .defaultBranchRef.name;
  if (heads.length === 1) {
    // -C drops local commits a stopped run never pushed: only pushed work counts.
    git(repo, ["switch", "-q", "-C", heads[0], `origin/${heads[0]}`]);
    syncSubmodules(repo);
    return { branch: heads[0], base };
  }
  const branch = branchName(number, title);
  git(repo, ["switch", "-q", "-c", branch, `origin/${base}`]);
  syncSubmodules(repo);
  git(repo, ["push", "-q", "-u", "origin", branch]);
  return { branch, base };
}

// The first half of a build's start: the checkout is clean and no one else
// is assigned. Returns `{ read }` (title and body) to go on with, or
// `{ stop: [blocked, unblocksWhen] }`.
export function readIssue(repo, { repository, number, build }) {
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    return {
      stop: [
        `The run's checkout has uncommitted paths before #${number}'s ${build}: ${someOf(dirty)}.`,
        "Someone commits or removes those paths in the run's checkout.",
      ],
    };
  }
  const read = ghJson(runProcess, ["issue", "view", String(number), "--repo", repository, "--json", "title,body,assignees"], `#${number}`);
  const me = ghJson(runProcess, ["api", "user"], "the signed-in login").login;
  const others = read.assignees.map(({ login }) => login).filter((login) => login !== me);
  if (others.length > 0) {
    return { stop: [`#${number} is assigned to ${others.join(", ")}, so another person owns the work.`, "The assignee hands the issue back."] };
  }
  return { read };
}

// The second half: the branch checked out, the issue assigned to the
// workflow's login and In Progress. Returns `{ branch, base }`.
export function takeIssue(repo, { repository, number, title }) {
  const taken = branchFor(repo, { repository, number, title });
  const assigned = runProcess("gh", ["issue", "edit", String(number), "--repo", repository, "--add-assignee", "@me"]);
  if (assigned.status !== 0) {
    throw new Error(`assigning #${number} failed: ${replyLine(assigned)}`);
  }
  inStatus(runProcess, { repository, issue: number, project: linkedProject(runProcess, repository), name: "In Progress" });
  return taken;
}
