// E4 and E5 of #162, from a follow-up the collect step found due to the
// comment, the closing or the question the owner sees. Each test runs the
// follow-up's real command in bash, writes the verdicts the judging session
// would write, and applies them to a fake GitHub. apply-wait.test.mjs and
// apply-failure.test.mjs hold the cases around these.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LINE } from "../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { ASKED, SHOWN } from "./texts.mjs";
import { apply, asker, dueFollowUp, prepare, SIX_RUNS, TWO_TIMEOUTS } from "./testing/apply-fixtures.mjs";
import { fakeGitHub } from "./testing/github.mjs";

test("E4: output that shows the result closes the follow-up with its command and output, and asks nobody", (t) => {
  const prepared = prepare(t, dueFollowUp(SIX_RUNS));
  const github = fakeGitHub();
  const { ask, asks } = asker();
  const verdicts = { verdict: "shown", evidence: "working runs: 6\npick timeouts: 0", reason: "six runs, no timeouts" };

  const written = apply({ github, prepared, verdicts, ask });

  assert.deepEqual(written.closed, [{ issue: 121, follows: "#200" }]);
  assert.deepEqual(github.closed, [121]);
  assert.equal(github.posted.length, 1);
  const [{ body }] = github.posted;
  assert.ok(body.startsWith(`${SHOWN.heading}\n\n${SHOWN.marker}`), "the comment is a record the queue can find again");
  assert.ok(body.includes(`\`${SIX_RUNS}\``), "it quotes the command");
  assert.ok(body.includes("working runs: 6\npick timeouts: 0"), "it quotes the output");
  assert.ok(body.includes(LINE), "it quotes the line");
  assert.deepEqual(asks, [], "the owner is asked nothing");
  assert.deepEqual(github.statuses.at(-1), "Done");
  assert.deepEqual(written.problems, []);
  // Keeps: no stage loosens or drops a result the request states, so the line stays as the owner wrote it.
  assert.equal(github.calls.some((call) => call.some((arg) => String(arg).startsWith("body="))), false);
});

test("E5: output that shows the result missed leaves the follow-up open and asks the owner", (t) => {
  const prepared = prepare(t, dueFollowUp(TWO_TIMEOUTS, 3));
  const github = fakeGitHub();
  const { ask, asks } = asker();
  const verdicts = { verdict: "missed", evidence: "working runs: 5\npick timeouts: 2", reason: "two pick timeouts" };

  const written = apply({ github, prepared, verdicts, ask });

  assert.deepEqual(github.closed, [], "the follow-up stays open");
  assert.deepEqual(written.asked, [{ issue: 121, why: "missed", recorded: true }]);
  assert.equal(asks.length, 1);
  assert.equal(asks[0].issue, 121);
  assert.ok(asks[0].question.includes(LINE), "the question quotes the line");
  assert.ok(asks[0].question.includes("working runs: 5 pick timeouts: 2"), "and the output");
  assert.ok(asks[0].question.includes("#121") && asks[0].question.includes("#200"));
  const [{ body }] = github.posted;
  assert.ok(body.startsWith(`${ASKED.heading}\n\n${ASKED.marker}`));
  assert.ok(body.includes("pick timeouts: 2") && body.includes(`\`${TWO_TIMEOUTS}\``));
});

test("Keeps: a verdict that quotes output the command never printed writes nothing", (t) => {
  const prepared = prepare(t, dueFollowUp(TWO_TIMEOUTS));
  const github = fakeGitHub();
  const { ask, asks } = asker();
  const invented = { verdict: "shown", evidence: "working runs: 6\npick timeouts: 0", reason: "six runs, no timeouts" };

  const excerpt = /nothing was written: #121's excerpt is not in its command's output word for word/u;
  assert.throws(() => apply({ github, prepared, verdicts: invented, ask }), excerpt);
  assert.deepEqual([github.posted, github.closed, asks], [[], [], []]);
});
