// #163 E1: refinement files a result that only the merged code can show as a
// follow-up on the board, with the owner's words, and leaves the issue's body
// to the refine session.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { classify } from "./queue.mjs";
import { followUpOf } from "./result-follow-up.mjs";
import { pickRoot, queueOf } from "./route.mjs";
import { issue as boardIssue, item, REPO } from "./testing/fake-project.mjs";
import { COMMAND, FILED, ISSUE, LINE, WHAT, WORDS } from "./testing/result-follow-up-bodies.mjs";
import { fakeGitHub } from "./testing/result-follow-up-github.mjs";
import { file } from "./testing/result-follow-up-run.mjs";

const REQUEST = `## Request\n\n> ${WORDS}\n`;

test("E1: refinement files a follow-up that quotes the owner's words, waits for the issue and sits in Backlog", (t) => {
  const gh = fakeGitHub({ issueBody: REQUEST });
  const found = file(t, gh);
  assert.equal(found.number, FILED);
  assert.equal(found.issueLine, false, "refinement writes the spec itself");
  assert.equal(gh.state.issueBody, REQUEST, "the issue's body is left to the refine session");
  const [filed, ...more] = gh.state.filed;
  assert.equal(more.length, 0);
  assert.equal(filed.title, `Follow-up of #${ISSUE}: ${WHAT}`);
  const read = followUpOf(filed.body);
  assert.deepEqual(read.follows, { repository: null, number: ISSUE }, "it names the issue it follows");
  assert.equal(read.line, LINE, "the owner's words stand on its Measured line, word for word");
  assert.equal(read.command, COMMAND);
  assert.match(filed.body, /changes no code/u);
  assert.deepEqual(gh.state.statuses, [{ status: "Backlog", item: "77" }]);
});

test("E1: the issue gets a comment that names the follow-up, and the spec gets its out-of-scope bullet", (t) => {
  const gh = fakeGitHub({ issueBody: REQUEST });
  const found = file(t, gh);
  const [note, ...rest] = gh.state.comments;
  assert.equal(rest.length, 0);
  assert.match(note.body, /^## Result moved to follow-up #200\n/u);
  assert.ok(note.body.includes(WORDS));
  assert.match(note.body, /spec carries no line for it/u);
  const owned = "owned by follow-up #200, which changes no code and waits for #89 to close.";
  assert.equal(found.outOfScope, `- ${WHAT}: ${owned}`);
});

test("E1: no queue refines, builds or merges the follow-up that refinement filed", (t) => {
  const gh = fakeGitHub({ issueBody: REQUEST });
  file(t, gh);
  const [{ body, title }] = gh.state.filed;
  const board = { repository: REPO, defaultBranch: "main", today: "2026-12-09", pullRequests: [], branches: [] };
  const issues = [boardIssue(1), boardIssue(7, { body, title })];
  const classified = classify({ ...board, items: [item(1, "Todo"), item(7, "Backlog")], issues });
  const group = classified.groups.find(({ rootIssueNumber }) => rootIssueNumber === 7);
  assert.equal(queueOf(group), "follow-up");
  for (const queue of ["refine", "build", "merge"]) {
    assert.notEqual(pickRoot(queue, classified, new Map()).issue, 7, `the ${queue} queue took the follow-up`);
  }
});

test("the script's own command line refuses what it cannot read before it calls GitHub", (t) => {
  const script = fileURLToPath(new URL("./result-follow-up-file.mjs", import.meta.url));
  const spec = join(scratch(t, "pbi-rfu-cli-"), "spec.json");
  writeFileSync(spec, "not json");
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const bad = run("move", "--repository=o/r", `--issue=${ISSUE}`, `--spec=${spec}`);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /is not a JSON file/u);
  const notANumber = run("move", "--repository=o/r", "--issue=abc", `--spec=${spec}`);
  assert.match(notANumber.stderr, /--issue must be an issue or pull request/u);
  assert.match(run("move", "--repository=o/r").stderr, /missing --issue/u);
  assert.match(run("rewrite", "--repository=o/r", "--issue=1", "--spec=x").stderr, /unknown command: rewrite/u);
});
