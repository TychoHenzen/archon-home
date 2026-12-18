// #191: the resolver's send-back to the merge, with a written direction, is
// followed by the merging session, not dropped by the merge script, and the
// send-back counts as followed only once a step that read it has settled. Each
// test runs the merge node's own text from the workflow (testing/nodes.mjs),
// with node and git faked, and settle as the settle node runs it.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { parseArgs } from "../../archon-shared/scripts/cli.mjs";
import { taskRepo } from "./testing/pbi-cli.mjs";
import { limitedRun, pbiIn, pick as stepPick } from "./testing/pbi-run.mjs";
import { runCommand } from "./complete.mjs";
import { REROUTE_FILE } from "./resolve.mjs";
import { fakeIssue } from "./testing/fake-issue.mjs";
import { bashOf, quoted, runScript } from "./testing/nodes.mjs";
import { route } from "./testing/retry-route.mjs";
import { ISSUE, repository, scratch } from "./testing/retry-run.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";
const HEAD = "a".repeat(40);
const FAKES = `node() { printf '%s\\n' "$@"; }\ngit() { echo ${HEAD}; }`;
const DIRECTION = "Rerun the failed lint check before you merge.";

// The resolver's send-back of #50 to its merge, as act records it for the next
// route, with `note` as the resolver's own words.
function sentBack(dir, note = DIRECTION) {
  const sent = { issue: ISSUE, owner: "complete-pr", note, reason: "the lint check failed", followed: false };
  writeFileSync(join(dir, REROUTE_FILE), JSON.stringify([sent]));
}

const followedIn = (dir) => JSON.parse(readFileSync(join(dir, REROUTE_FILE), "utf8")).map((sent) => sent.followed);

// The flags the merge node hands complete.mjs for `pick`, as it parses them.
function flagsOf(t, pick) {
  const at = (name) => String(pick[name] ?? 0);
  const substitutions = {
    "$pick.output.pull_request": at("pull_request"),
    "$pick.output.answer": at("answer"),
    "$pick.output.follow_up": at("follow_up"),
    "$pick.output.retry_note": at("retry_note"),
    "$pick.output.rerouted": at("rerouted"),
    "$INPUTS.repository": quoted(repository),
  };
  const script = `${FAKES}\n${bashOf(STEP, "merge")}`;
  const run = runScript({ script, substitutions, dir: scratch(t) });
  assert.equal(run.status, 0, run.stderr);
  return parseArgs(run.stdout.trim().split("\n").slice(1));
}

// complete.mjs run on those flags, with every process it starts recorded.
function merged(args) {
  const calls = [];
  const run = (_file, [script]) => {
    calls.push(script.split(/[\\/]/u).at(-1));
    const proof = { outcome: "ordinary", result: "finished", ok: true };
    return { status: 0, stdout: JSON.stringify(proof), stderr: "" };
  };
  return { result: JSON.parse(runCommand(args, run)), calls };
}

// Settle's run on the merge step of #50 that carried `pick`. `env` says whether
// a usage limit cut the step off.
function settled(t, dir, pick, env) {
  const { repo } = taskRepo(t);
  const complete = { outcome: "advanced", blocked: "", unblocks_when: "", summary: "merged", question: "" };
  const step = join(dir, "step.json");
  writeFileSync(step, JSON.stringify({ pick: { ...stepPick("complete-pr"), issue: ISSUE, ...pick }, complete }));
  const flags = [`--step=${step}`, `--history=${join(dir, "history.json")}`, `--repository=${repository}`, `--repo=${repo}`];
  const run = pbiIn(["settle", "--queue=merge", ...flags], repo, env);
  assert.equal(run.status, 0, run.stderr);
}

const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...plain } = process.env;

test("E1: the merging session gets the send-back's direction and no script merges first", (t) => {
  const dir = scratch(t);
  sentBack(dir);
  const first = route(fakeIssue(), dir, "merge");
  assert.deepEqual([first.action, first.chose, first.rerouted], ["assess", "complete-pr", 1]);
  assert.ok(first.note.startsWith(DIRECTION), first.note);
  assert.equal(first.answer + first.follow_up + first.retry_note, 0, "no comment holds it");

  const args = { ...flagsOf(t, { ...first, owner: "complete-pr", pull_request: 70 }), head: HEAD };
  const { result, calls } = merged(args);
  assert.equal(result.route, "session", result.summary);
  assert.match(result.summary, /the direction in send-back 1 directs this step/u);
  assert.deepEqual(calls, ["wait-required-checks.mjs"], "no merge script ran");
});

test("E2: a merge cut off by a usage limit gets the direction again, and settle then marks it followed", (t) => {
  const dir = scratch(t);
  sentBack(dir);
  const first = route(fakeIssue(), dir, "merge");
  assert.deepEqual(followedIn(dir), [false], "routing alone does not follow it");

  settled(t, dir, { rerouted: first.rerouted }, limitedRun(t));
  assert.deepEqual(followedIn(dir), [false], "the cut-off step did not finish");

  const again = route(fakeIssue(), dir, "merge");
  assert.deepEqual([again.rerouted, again.chose], [1, "complete-pr"]);
  assert.ok(again.note.startsWith(DIRECTION), again.note);

  settled(t, dir, { rerouted: again.rerouted }, plain);
  assert.deepEqual(followedIn(dir), [true], "the step that read it ran");
  const after = route(fakeIssue(), dir, "merge");
  assert.equal(after.rerouted, 0);
  assert.ok(!after.note.includes(DIRECTION), "no later step gets it");
});

test("Keeps: a send-back with no written direction still merges by script", (t) => {
  const dir = scratch(t);
  sentBack(dir, "");
  const first = route(fakeIssue(), dir, "merge");
  assert.equal(first.rerouted, 0, "the workflow's own sentence is no direction");
  assert.deepEqual(followedIn(dir), [true], "nothing waits, so it is followed at once");
  const args = { ...flagsOf(t, { ...first, owner: "complete-pr", pull_request: 70 }), head: HEAD };
  const { result, calls } = merged(args);
  assert.equal(result.route, "merged", result.summary);
  assert.deepEqual(calls, ["ordinary-proof.mjs", "complete-pr.mjs"]);
});

test("Keeps: a send-back is marked followed once, and a settled step does not mark a later one", (t) => {
  const dir = scratch(t);
  sentBack(dir);
  settled(t, dir, { rerouted: 1 }, plain);
  settled(t, dir, { rerouted: 1 }, plain);
  assert.deepEqual(followedIn(dir), [true]);
  settled(t, dir, {}, plain);
  assert.deepEqual(followedIn(dir), [true]);
});

test("Keeps: a send-back to another step still reaches that step's note, and is followed after it", (t) => {
  const dir = scratch(t);
  const sent = { issue: ISSUE, owner: "fix-pr-review", note: "Fix only the lint finding.", reason: "r", followed: false };
  writeFileSync(join(dir, REROUTE_FILE), JSON.stringify([sent]));
  const first = route(fakeIssue(), dir, "merge");
  assert.deepEqual([first.chose, first.rerouted], ["fix-pr-review", 1]);
  assert.ok(first.note.startsWith(sent.note), first.note);
  settled(t, dir, { rerouted: first.rerouted, owner: "fix-pr-review" }, plain);
  assert.deepEqual(followedIn(dir), [true]);
});
