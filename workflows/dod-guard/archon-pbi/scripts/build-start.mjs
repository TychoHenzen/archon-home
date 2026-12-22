// What both spec builds share (spec.mjs says which root takes which): the
// test-first build (tdd-cli.mjs) and the plain build (plain-cli.mjs) each
// start on a clean checkout, claim the issue, check out its codex/ branch
// (issue-branch.mjs) and end with that branch pushed.
import { pushSubmoduleArt } from "../../archon-shared/scripts/submodule-art.mjs";
import { ghJson, inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { changedPaths } from "./checkout.mjs";
import { withNote } from "./index-lock.mjs";
import { runProcess } from "./discoveries.mjs";
import { branchFor } from "./issue-branch.mjs";
import { git } from "./refs.mjs";

export { git };

export function someOf(paths, count = 5) {
  const listed = paths.slice(0, count).join(", ");
  return paths.length > count ? `${listed} and ${paths.length - count} more` : listed;
}

// A build's start summary, with what its branch step did when it did anything.
export const withBranchNote = (summary, note) => (note ? `${summary}. ${note}` : summary);

// Pushes the checkout's head to the branch and checks origin holds it, after
// the submodule commits it records have reached their own remotes (#254).
// Returns the head.
export function pushed(repo, branch) {
  pushSubmoduleArt(repo, "HEAD");
  git(repo, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
  const remote = git(repo, ["ls-remote", "--heads", "origin", branch]).split(/\s+/u)[0] ?? "";
  const head = git(repo, ["rev-parse", "HEAD"]);
  if (remote !== head) {
    const found = remote.slice(0, 8) || "nothing";
    throw new Error(`origin/${branch} is at ${found} after the push, not ${head.slice(0, 8)}`);
  }
  return head;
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

function claim({ repository, number }) {
  const assigned = runProcess("gh", ["issue", "edit", String(number), "--repo", repository, "--add-assignee", "@me"]);
  if (assigned.status !== 0) {
    throw new Error(`assigning #${number} failed: ${replyLine(assigned)}`);
  }
  const project = linkedProject(runProcess, repository);
  inStatus(runProcess, { repository, issue: number, project, name: "In Progress" });
}

// The second half: the branch checked out, the issue assigned to the
// workflow's login and In Progress. With `keep`, the commits a stopped run
// left unpushed on the branch go to GitHub first (branchFor). Returns
// `{ branch, base, note }`.
export function takeIssue(repo, { repository, number, title, keep = false }) {
  const base = ghJson(runProcess, ["repo", "view", repository, "--json", "defaultBranchRef"], "the default branch")
    .defaultBranchRef.name;
  const taken = branchFor(repo, { number, title, keep, base });
  withNote(taken.note, () => claim({ repository, number }));
  return taken;
}
