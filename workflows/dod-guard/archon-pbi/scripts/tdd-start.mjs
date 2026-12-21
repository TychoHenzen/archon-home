// Starts the test-first build of a spec: the branch, the issue on the Project,
// the first state and the files the turns read.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, readIssue, takeIssue, withBranchNote } from "./build-start.mjs";
import { issueOf } from "./pbi-io.mjs";
import { examplesFrom } from "./spec.mjs";
import { capWriter, issuePath, writeState } from "./tdd-files.mjs";
import { closeCapped, cycleCounts, doneIds, newState, PROFILES } from "./tdd.mjs";

const stopped = (blocked, unblocksWhen) =>
  JSON.stringify({ outcome: "blocked", branch: "", left: 0, blocked, unblocks_when: unblocksWhen, summary: blocked });

// The build's first state: the examples that the branch's commits already
// closed, and the passing cases they count for the others.
function openState({ repository, number, dir, repo }, { branch, base, examples }) {
  const range = `origin/${base}..HEAD`;
  const done = doneIds(git(repo, ["log", "--format=%(trailers:key=Example,valueonly)", range]));
  const cycles = cycleCounts(git(repo, ["log", "--format=%(trailers:key=Cycle,valueonly)", range]));
  mkdirSync(join(dir, "turns"), { recursive: true });
  const fresh = newState({ issue: number, repository, branch, base, examples, done, cycles });
  return closeCapped(fresh, capWriter(repo, dir));
}

function keepRun(dir, { state, examples, body }) {
  writeState(dir, state);
  for (const { id, text } of examples) {
    writeFileSync(join(dir, `${id}.md`), `${text}\n`);
  }
  writeFileSync(issuePath(dir), `${body}\n`);
}

function start({ repository, number, dir, repo }) {
  const { read, stop } = readIssue(repo, { repository, number, build: "build" });
  if (stop) {
    return stopped(...stop);
  }
  const examples = examplesFrom(read.body);
  const { branch, base, note } = takeIssue(repo, { repository, number, title: read.title });
  const state = openState({ repository, number, dir, repo }, { branch, base, examples });
  keepRun(dir, { state, examples, body: read.body });
  const left = state.examples.filter(({ done: closed }) => !closed).length;
  const summary = withBranchNote(`${branch}: ${left} of ${examples.length} examples left to build`, note);
  return JSON.stringify({ outcome: "ready", branch, left, blocked: "", unblocks_when: "", summary });
}

// next-ticket's start, for a spec: the branch (new, or the one a stopped run
// pushed), the assignee, In Progress, and the examples still to do.
export function startCommand({ repository, issue, dir, repo }) {
  const number = issueOf(issue);
  if (!Object.hasOwn(PROFILES, repository)) {
    return stopped(
      `${repository} has no test-first profile in tdd.mjs, so #${number}'s spec cannot be built there.`,
      "Someone adds the repository's test commands to PROFILES in tdd.mjs. Until then the route gives the repository's specs the plain build.",
    );
  }
  try {
    return start({ repository, number, dir, repo });
  } catch (error) {
    return stopped(
      `The spec build could not start on #${number}: ${error.message}`,
      "Someone fixes what the message names, then the queue starts the build again.",
    );
  }
}
