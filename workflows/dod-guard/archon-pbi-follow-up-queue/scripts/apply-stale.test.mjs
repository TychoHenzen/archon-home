import assert from "node:assert/strict";
import { test } from "node:test";
import { ASKED } from "./texts.mjs";
import { followUpBody } from "../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { apply, asker, dueFollowUp, prepare, SIX_RUNS, TWO_TIMEOUTS } from "./testing/apply-fixtures.mjs";
import { comment, fakeGitHub } from "./testing/github.mjs";

const missed = { verdict: "missed", evidence: "pick timeouts: 2", reason: "two pick timeouts" };
const shown = { verdict: "shown", evidence: "working runs: 6", reason: "six working runs" };

test("a stale queued closure or owner question never touches a closed follow-up", (t) => {
  for (const verdicts of [shown, missed, { verdict: "not-yet", evidence: "", reason: "not measured" }]) {
    const github = fakeGitHub({ current: { 121: { state: "CLOSED", body: followUpBody() } } });
    const { ask, asks } = asker();
    const command = verdicts === missed ? TWO_TIMEOUTS : SIX_RUNS;
    const written = apply({ github, prepared: prepare(t, dueFollowUp(command, 20)), verdicts, ask });
    assert.deepEqual([github.posted, github.closed, github.statuses, asks], [[], [], [], []]);
    assert.match(written.problems[0], /already closed; skipped stale verdict/u);
  }
});

test("a changed measurement or a newly posted owner question stops stale apply", (t) => {
  for (const github of [
    fakeGitHub({ current: { 121: {
      state: "OPEN", body: followUpBody({ line: "Measured: a changed requirement, by `test`" }),
    } } }),
    fakeGitHub({ comments: { 121: [comment(80, `${ASKED.heading}\n\n${ASKED.marker}\n\nwaiting on owner`)] } }),
  ]) {
    const { ask, asks } = asker();
    const written = apply({ github, prepared: prepare(t, dueFollowUp(SIX_RUNS)), verdicts: shown, ask });
    assert.deepEqual([github.posted, github.closed, github.statuses, asks], [[], [], [], []]);
    assert.match(written.problems[0], /skipped stale verdict/u);
  }
});
