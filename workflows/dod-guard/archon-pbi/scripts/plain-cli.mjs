// The script nodes of the plain build (owner, 2026-12-03). It builds a spec root that takes no
// test-first build (spec.mjs buildOf): every chore, and a feature, design change or bug in a
// repository with no test-first profile. Refinement decided the design, so one implement session
// (commands/implement.md) works from the issue's acceptance criteria on the root's branch. These
// two commands bracket that session, and each prints JSON for its node's output_format:
//
//   - start claims the issue and checks out its branch, resuming one a
//     stopped run left. It pushes the commits that run's session made but
//     finish never pushed first, so a session that stopped blocked loses no
//     work.
//   - finish checks the session left the branch clean, with commits of its
//     own, and pushes it. The draft pull request follows, on dod-guard's
//     ordinary path, since a spec root has no step plans and no handoff.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { git, readIssue, someOf, takeIssue, withBranchNote } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { issueOf } from "./pbi-io.mjs";
import { publishPlain } from "./plain-publish.mjs";
import { criteriaOf } from "./spec.mjs";

const statePath = (dir) => join(dir, "state.json");
const commits = (count) => `${count} ${count === 1 ? "commit" : "commits"}`;
const print = (outcome, blocked, unblocksWhen, summary = blocked, branch = "") =>
  JSON.stringify({ outcome, branch, blocked, unblocks_when: unblocksWhen, summary });

function startCommand({ repository, issue, dir, repo }) {
  const number = issueOf(issue);
  try {
    const { read, stop } = readIssue(repo, { repository, number, build: "build" });
    if (stop) {
      return print("blocked", ...stop);
    }
    const criteria = criteriaOf(read.body);
    if (criteria.length === 0) {
      return print(
        "blocked",
        `#${number} has no checkbox under ## Acceptance criteria, so the plain build has nothing to deliver.`,
        "refine-spec writes the issue's acceptance criteria.",
      );
    }
    const { branch, base, note } = takeIssue(repo, { repository, number, title: read.title, keep: true });
    const ahead = Number(git(repo, ["rev-list", "--count", `origin/${base}..HEAD`]));
    mkdirSync(dir, { recursive: true });
    writeFileSync(statePath(dir), `${JSON.stringify({ issue: number, repository, branch, base })}\n`);
    const found = `${branch}: ${criteria.length} acceptance criteria to deliver`;
    const summary = withBranchNote(`${found}, ${commits(ahead)} on the branch already`, note);
    return print("ready", "", "", summary, branch);
  } catch (error) {
    return print(
      "blocked",
      `The plain build could not start on #${number}: ${error.message}`,
      "Someone fixes what the message names, then the queue starts the build again.",
    );
  }
}

const AGAIN = "Someone fixes what the message names, then the queue runs the build again.";

// The commits the branch has ahead of its base, when the implementation left
// it fit to push, or else `stop`, the blocked result's two lines.
function leftBehind(repo, { issue, branch, base }) {
  const current = git(repo, ["branch", "--show-current"]);
  if (current !== branch) {
    const found = current || "a detached HEAD";
    return { stop: [`#${issue}'s implementation left the checkout on ${found}, not ${branch}.`, AGAIN] };
  }
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    const paths = `#${issue}'s implementation left uncommitted paths: ${someOf(dirty)}.`;
    return { stop: [paths, "Someone reads the kept edits that the stop's report names, if any of them is wanted."] };
  }
  const ahead = Number(git(repo, ["rev-list", "--count", `origin/${base}..HEAD`]));
  return ahead === 0 ? { stop: [`#${issue}'s implementation committed nothing on ${branch}.`, AGAIN] } : { ahead };
}

function pushWork(repo, state) {
  const { stop, ahead } = leftBehind(repo, state);
  if (stop) {
    return print("blocked", ...stop);
  }
  const { branch, base } = state;
  const head = publishPlain(repo, state);
  const summary = `${branch} is pushed at ${head.slice(0, 8)}, ${commits(ahead)} ahead of ${base}.`;
  return print("ready", "", "", summary, branch);
}

// Runs once the implement session declared its work done. It always prints a
// result for the step to read. Uncommitted paths stop it and stay where they
// are: settle keeps them on a kept/ branch (kept.mjs), and the next run's
// session redoes the work from the branch's last commit.
function finishCommand({ dir, repo }) {
  if (!existsSync(statePath(dir))) {
    return print("blocked", "The plain build never started.", "The start step's message says what to fix.");
  }
  const state = JSON.parse(readFileSync(statePath(dir), "utf8"));
  try {
    return pushWork(repo, state);
  } catch (error) {
    return print("blocked", `#${state.issue}'s build could not finish: ${error.message}`, AGAIN);
  }
}

runCli({
  url: import.meta.url,
  name: "plain-cli.mjs",
  commands: {
    start: startCommand,
    finish: finishCommand,
  },
});
