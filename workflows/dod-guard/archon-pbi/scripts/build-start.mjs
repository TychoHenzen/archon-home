// What both spec builds share (spec.mjs says which root takes which): the
// test-first build (tdd-cli.mjs) and the plain build (plain-cli.mjs) each
// start on a clean checkout, claim the issue, check out its codex/ branch and
// end with that branch pushed. A stopped run's branch is resumed, never
// recreated, so a second run goes on from the commits the first one pushed.
import { ghJson, inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { syncSubmodules } from "../../archon-shared/scripts/submodules.mjs";
import { changedPaths } from "./checkout.mjs";
import { clearLeftoverLock } from "./index-lock.mjs";
import { runProcess } from "./discoveries.mjs";
import { undoKept } from "./kept-undo.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { git } from "./refs.mjs";

export { git };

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

// Puts the checkout on the issue's `branch` at GitHub's copy of it. Returns
// the note for the run's log: where the commits that only the local branch
// held went, and what became of a kept commit at the branch's tip, or "".
// -C resets the branch to origin's copy. The test-first build wants that,
// because the only commit its scripts leave unpushed is a red test, which
// settle has kept on a kept/ branch (publish.mjs) and never pushes to the
// issue branch. The plain build first puts the commits a stopped session
// made on GitHub (keep): its session commits as it works and only finish
// pushes. They go to the branch, or to a kept/ branch when GitHub's copy
// moved too (publish.mjs), so the reset loses nothing.
// A kept commit that a run before #88 left at the branch's tip is undone, so
// the build redoes the cut-off work from the start (kept-undo.mjs).
export function resumeBranch(repo, { branch, issue, keep }) {
  const published = keep ? publishBranch(repo, { branch, issue }) : null;
  git(repo, ["switch", "-q", "-C", branch, `origin/${branch}`]);
  syncSubmodules(repo);
  const undone = undoKept(repo, { branch, issue });
  const sent = published ? publishNote(published, git(repo, ["rev-parse", "HEAD"])) : "";
  return [sent, undone.note].filter(Boolean).join(" ");
}

// Returns `{ branch, base, note }`, where `note` is the lock file it removed
// (index-lock.mjs) and resumeBranch's, or "" for a branch it just made in a
// checkout with no leftover lock. `base` is the default branch.
export function branchFor(repo, { repository, number, title, keep, base }) {
  const lock = clearLeftoverLock(repo);
  git(repo, ["fetch", "-q", "origin"]);
  const heads = git(repo, ["ls-remote", "--heads", "origin", `codex/${number}-*`])
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split("\t")[1].replace("refs/heads/", ""));
  if (heads.length > 1) {
    throw new Error(`#${number} has several branches on origin: ${heads.join(", ")}`);
  }
  if (heads.length === 1) {
    const resumed = resumeBranch(repo, { branch: heads[0], issue: number, keep });
    return { branch: heads[0], base, note: [lock, resumed].filter(Boolean).join(" ") };
  }
  const branch = branchName(number, title);
  git(repo, ["switch", "-q", "-c", branch, `origin/${base}`]);
  syncSubmodules(repo);
  git(repo, ["push", "-q", "-u", "origin", branch]);
  return { branch, base, note: lock };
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
  const fields = ["issue", "view", String(number), "--repo", repository, "--json", "title,body,assignees"];
  const read = ghJson(runProcess, fields, `#${number}`);
  const me = ghJson(runProcess, ["api", "user"], "the signed-in login").login;
  const others = read.assignees.map(({ login }) => login).filter((login) => login !== me);
  if (others.length > 0) {
    const owned = `#${number} is assigned to ${others.join(", ")}, so another person owns the work.`;
    return { stop: [owned, "The assignee hands the issue back."] };
  }
  return { read };
}

// The second half: the branch checked out, the issue assigned to the
// workflow's login and In Progress. With `keep`, the commits a stopped run
// left unpushed on the branch go to GitHub first (branchFor). Returns
// `{ branch, base, note }`.
export function takeIssue(repo, { repository, number, title, keep = false }) {
  const base = ghJson(runProcess, ["repo", "view", repository, "--json", "defaultBranchRef"], "the default branch")
    .defaultBranchRef.name;
  const taken = branchFor(repo, { repository, number, title, keep, base });
  const assigned = runProcess("gh", ["issue", "edit", String(number), "--repo", repository, "--add-assignee", "@me"]);
  if (assigned.status !== 0) {
    throw new Error(`assigning #${number} failed: ${replyLine(assigned)}`);
  }
  const project = linkedProject(runProcess, repository);
  inStatus(runProcess, { repository, issue: number, project, name: "In Progress" });
  return taken;
}
