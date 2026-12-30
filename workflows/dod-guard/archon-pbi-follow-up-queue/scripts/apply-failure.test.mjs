// A GitHub write that fails or is cut short while apply works (E4 and E5 of
// #162): what was written stands, the report says what was not, and no other
// follow-up loses its writes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ASKED, SHOWN } from "./texts.mjs";
import { followUpBody } from "../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { apply, asker, dueFollowUp, failingOn, prepare, SIX_RUNS, TWO_TIMEOUTS } from "./testing/apply-fixtures.mjs";
import { comment, fakeGitHub } from "./testing/github.mjs";

const missed = { verdict: "missed", evidence: "pick timeouts: 2", reason: "two pick timeouts" };
const shown = { verdict: "shown", evidence: "working runs: 6", reason: "six working runs" };

test("a question the owner could not be asked leaves no record, so the next run asks again", (t) => {
  const github = fakeGitHub();
  const prepared = prepare(t, dueFollowUp(TWO_TIMEOUTS));
  const failing = asker({ asked: false, parked: false, problem: "the question was not asked: park refused" });

  const written = apply({ github, prepared, verdicts: missed, ask: failing.ask });

  assert.deepEqual(written.asked, [{ issue: 121, why: "missed", recorded: false }]);
  assert.deepEqual(github.posted, []);
  assert.deepEqual(written.problems, ["#121: the question was not asked: park refused"]);
});

test("a question that went on the issue instead of Archon is still recorded", (t) => {
  const github = fakeGitHub();
  const prepared = prepare(t, dueFollowUp(TWO_TIMEOUTS));
  const onIssue = asker({ asked: false, parked: true, problem: "the question went on the issue instead of to Archon" });

  const written = apply({ github, prepared, verdicts: missed, ask: onIssue.ask });

  assert.equal(github.posted.length, 1);
  assert.equal(written.problems.length, 1);
});

test("a question asked whose record cannot be posted is reported, and not hidden", (t) => {
  const github = failingOn(fakeGitHub(), /^api -X POST repos\/\S+\/issues\/121\/comments /u);
  const { ask, asks } = asker();

  const written = apply({ github, prepared: prepare(t, dueFollowUp(TWO_TIMEOUTS)), verdicts: missed, ask });

  assert.equal(asks.length, 1, "the owner was asked");
  assert.deepEqual(written.asked, [{ issue: 121, why: "missed", recorded: false }]);
  assert.match(written.problems[0], /^#121: the owner was asked, but the record was not posted: /u);
});

test("a close that fails for one follow-up leaves the others closed, and the report names it", (t) => {
  const prepared = prepare(t, ...[121, 122, 123].map((issue) => dueFollowUp(SIX_RUNS, 1, issue)));
  const github = failingOn(fakeGitHub(), /^api --method PATCH repos\/\S+\/issues\/122 /u);

  const written = apply({ github, prepared, verdicts: [121, 122, 123].map((issue) => ({ issue, ...shown })) });

  assert.deepEqual(github.closed, [121, 123]);
  assert.deepEqual(written.closed.map(({ issue }) => issue), [121, 123]);
  assert.equal(written.problems.length, 1);
  assert.match(written.problems[0], /^#122: closing #122 failed: /u);
});

test("a run that stopped after closing the issue finishes without commenting twice", (t) => {
  const earlier = comment(70, `${SHOWN.heading}\n\n${SHOWN.marker}\n\nclosed by an earlier run`);
  const github = fakeGitHub({ comments: { 121: [earlier] } });

  apply({ github, prepared: prepare(t, dueFollowUp(SIX_RUNS)), verdicts: shown });

  assert.deepEqual(github.posted, []);
  assert.deepEqual(github.closed, [121]);
});

test("a Project that will not take Done leaves the issue closed and names what to finish", (t) => {
  const github = fakeGitHub({ failProject: true });

  const written = apply({ github, prepared: prepare(t, dueFollowUp(SIX_RUNS)), verdicts: shown });

  assert.deepEqual(github.closed, [121]);
  assert.match(written.problems[0], /^#121 was not set to Done on its Project: /u);
});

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
