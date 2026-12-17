// Output that cannot show the result yet (E4 of #162, design decision 4): the
// follow-up waits for the next day, and asks the owner only after the days
// run out. The session's words in a not-yet verdict are never quoted as output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LINE } from "../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { actionOf } from "./apply.mjs";
import { apply, asker, dueFollowUp, prepare, QUIET } from "./testing/apply-fixtures.mjs";
import { fakeGitHub } from "./testing/github.mjs";

test("E4: output that cannot show the result yet writes nothing and leaves the follow-up for the next day", (t) => {
  const prepared = prepare(t, dueFollowUp(QUIET, 2));
  const github = fakeGitHub();
  const { ask, asks } = asker();

  const verdicts = { verdict: "not-yet", evidence: "", reason: "only a quiet evening, with no working runs" };
  const written = apply({ github, prepared, verdicts, ask });

  assert.deepEqual(written.waiting, [{ issue: 121, reason: "only a quiet evening, with no working runs" }]);
  assert.deepEqual([github.posted, github.closed, asks], [[], [], []]);
});

test("a follow-up still not shown after 14 days asks the owner, and 13 days does not", (t) => {
  const session = "words the judging session wrote, which the command never printed";
  const verdicts = { verdict: "not-yet", evidence: session, reason: "every evening so far was quiet" };
  const waiting = asker();
  apply({ github: fakeGitHub(), prepared: prepare(t, dueFollowUp(QUIET, 13)), verdicts, ask: waiting.ask });
  assert.deepEqual(waiting.asks, []);

  const github = fakeGitHub();
  const asking = asker();
  const written = apply({ github, prepared: prepare(t, dueFollowUp(QUIET, 14)), verdicts, ask: asking.ask });
  assert.deepEqual(written.asked, [{ issue: 121, why: "overdue", recorded: true }]);
  const [{ question }] = asking.asks;
  assert.match(question, /waited 14 days since #200 closed, and no run of its command has printed output/u);
  assert.ok(question.includes(LINE));
  assert.deepEqual(github.closed, [], "waiting out the days never closes the follow-up");
  assert.equal(actionOf({ days: 14 }, { verdict: "not-yet" }, 14).why, "overdue");
  assert.equal(actionOf({ days: 13 }, { verdict: "not-yet" }, 14).kind, "wait");
  // Nothing checked the session's words against the output, so nothing quotes them as the output.
  assert.ok(!question.includes(session), "the question quotes no output");
  assert.ok(!github.posted[0].body.includes(session), "nor does the record on the issue");
});
