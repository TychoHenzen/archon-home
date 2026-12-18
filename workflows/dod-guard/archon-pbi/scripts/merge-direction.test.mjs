// #157 E1: a merge the assessment session picks while the owner's answer
// waits is done by the session that reads it, not by the merge script, which
// reads no comment; the answer is marked used only after that step. Each test
// runs the merge node's own text from the workflow (testing/nodes.mjs), with
// node and git faked, so the flags it hands complete.mjs are the real ones.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../../archon-shared/scripts/cli.mjs";
import { answerBody } from "./answers.mjs";
import { runCommand } from "./complete.mjs";
import { followed } from "./pending.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { bashOf, quoted, runScript } from "./testing/nodes.mjs";
import { route } from "./testing/retry-route.mjs";
import { repository, scratch } from "./testing/retry-run.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";
const HEAD = "a".repeat(40);
// `node` prints the flags the merge node gives it, one a line.
const FAKES = `node() { printf '%s\\n' "$@"; }\ngit() { echo ${HEAD}; }`;

// The flags the merge node hands complete.mjs for `pick`, as it parses them.
function flagsOf(t, pick) {
  const at = (name) => String(pick[name]);
  const substitutions = {
    "$pick.output.pull_request": at("pull_request"),
    "$pick.output.answer": at("answer"),
    "$pick.output.follow_up": at("follow_up"),
    "$pick.output.retry_note": at("retry_note"),
    "$pick.output.rerouted": String(pick.rerouted ?? 0),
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

test("E1: the answer reaches the session that merges, then is used", (t) => {
  const hub = fakeIssue();
  const said = "Merge only once the README names the new flag.";
  post(hub, answerBody("May #50 merge now?", said));
  const first = route(hub, scratch(t), "merge");
  assert.equal(first.action, "assess");
  assert.ok(first.answer > 0 && first.note.includes(said), first.note);

  const pick = { ...first, owner: "complete-pr", pull_request: 70 };
  const { result, calls } = merged({ ...flagsOf(t, pick), head: HEAD });
  assert.equal(result.route, "session", result.summary);
  assert.match(result.summary, /the answer in comment \d+ directs this step/u);
  assert.deepEqual(calls, ["wait-required-checks.mjs"], "nothing merged");

  const again = route(hub, scratch(t), "merge");
  assert.equal(again.answer, first.answer, "the merge did not use it");
  assert.equal(followed(repository, pick, hub.gh), "", "the step ran");
  const after = route(hub, scratch(t), "merge");
  assert.deepEqual([after.answer, after.note], [0, ""]);
});

test("Keeps: with no direction waiting the script merges", (t) => {
  const hub = fakeIssue();
  const first = route(hub, scratch(t), "merge");
  const ids = [first.answer, first.follow_up, first.retry_note];
  assert.deepEqual(ids, [0, 0, 0]);
  const pick = { ...first, owner: "complete-pr", pull_request: 70 };
  const args = { ...flagsOf(t, pick), head: HEAD };
  assert.equal(args.answer + args["follow-up"] + args["retry-note"] + args.rerouted, "0000");
  const { result, calls } = merged(args);
  assert.equal(result.route, "merged", result.summary);
  assert.deepEqual(calls, ["ordinary-proof.mjs", "complete-pr.mjs"]);
});

test("a follow-up or a retry note sends the merge to the session too", (t) => {
  for (const key of ["follow_up", "retry_note"]) {
    const pick = { pull_request: 70, answer: 0, follow_up: 0, retry_note: 0 };
    const args = { ...flagsOf(t, { ...pick, [key]: 31 }), head: HEAD };
    const { result, calls } = merged(args);
    assert.equal(result.route, "session", key);
    assert.deepEqual(calls, ["wait-required-checks.mjs"], key);
  }
});
