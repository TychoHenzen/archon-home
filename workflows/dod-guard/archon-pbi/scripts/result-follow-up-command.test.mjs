// #163: the script's command line. `file` is how refinement files the follow-up
// and leaves the checklists alone, and `move` is how the submit step takes the
// line off the issue's checklist and, with `--pull`, the pull request's (E2).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { requestOf } from "./result-follow-up-file.mjs";
import { fileFollowUp } from "./result-follow-up-move.mjs";
import {
  COMMAND,
  ISSUE,
  ISSUE_BODY,
  MEASURED,
  PULL,
  PULL_BODY,
  WHAT,
  WORDS,
} from "./testing/result-follow-up-bodies.mjs";
import { fakeGitHub } from "./testing/result-follow-up-github.mjs";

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

// The options a session gives the script, with the spec file it writes.
function options(t, extra = {}) {
  const spec = join(scratch(t, "pbi-rfu-spec-"), "follow-up.json");
  writeFileSync(spec, JSON.stringify({ what: WHAT, command: COMMAND, words: WORDS }));
  return { repository: "o/r", issue: String(ISSUE), spec, ...extra };
}

// What the script does for `name` and `args`: its request, run against the fake GitHub.
function ran(t, name, args) {
  const gh = fakeGitHub();
  fileFollowUp(gh.run, { ...requestOf(name, args), scratch: scratch(t, "pbi-rfu-run-") });
  return gh.state;
}

test("the file command asks for no take, the move command asks for it, and --pull names the pull request", (t) => {
  const args = options(t);
  const spec = { what: WHAT, command: COMMAND, words: WORDS };
  assert.deepEqual(requestOf("file", args), { repository: "o/r", issue: ISSUE, pull: null, ...spec, take: false });
  assert.deepEqual(requestOf("move", args), { repository: "o/r", issue: ISSUE, pull: null, ...spec, take: true });
  assert.equal(requestOf("move", { ...args, pull: String(PULL) }).pull, PULL);
  assert.throws(() => requestOf("move", { ...args, pull: "x" }), /--pull must be an issue or pull request/u);
});

test("E1: the file command leaves the issue's body and the pull request's alone", (t) => {
  const state = ran(t, "file", options(t, { pull: String(PULL) }));
  assert.equal(state.filed.length, 1, "it filed the follow-up");
  assert.equal(state.issueBody, ISSUE_BODY);
  assert.equal(state.pullBody, PULL_BODY);
  assert.deepEqual(state.edits, []);
});

test("E2: the move command with --pull takes the line off the issue's checklist and the pull request's", (t) => {
  const state = ran(t, "move", options(t, { pull: String(PULL) }));
  assert.equal(state.issueBody.includes(MEASURED), false, "off the issue's checklist");
  assert.equal(state.pullBody.includes(MEASURED), false, "off the pull request's checklist");
  assert.deepEqual(state.edits.toSorted(), ["issue", "pull"]);
});

test("E2: the move command without --pull takes the line off the issue's checklist only", (t) => {
  const state = ran(t, "move", options(t));
  assert.equal(state.issueBody.includes(MEASURED), false);
  assert.equal(state.pullBody, PULL_BODY, "no pull request was named, so none was edited");
  assert.deepEqual(state.edits, ["issue"]);
});
