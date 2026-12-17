// E4 and E5 of #162, from a follow-up the collect step found due to the
// comment, the closing or the question the owner sees. Each test runs the
// follow-up's real command in bash, writes the verdicts the judging session
// would write, and applies them to a fake GitHub.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { followUpBody, LINE } from "../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { actionOf, applyVerdicts } from "./apply.mjs";
import { executeCommand } from "./execute.mjs";
import { followUpOf } from "../../archon-pbi/scripts/result-follow-up.mjs";
import { outputPath, queuePath, ranPath, readJson } from "./run-files.mjs";
import { ASKED, SHOWN } from "./texts.mjs";
import { comment, fakeGitHub } from "./testing/github.mjs";

const NOW = Date.parse("2026-12-18T09:00:00Z");
const BASE = { branch: "main", sha: "1a2b3c4d5e6f" };

// The follow-up #121 waits for issue #200 and its Measured line names `command`.
const dueFollowUp = (command, days = 1) => ({
  issue: 121,
  follows: "#200",
  followedIn: "o/r",
  closedAt: "2026-12-17T08:00:00Z",
  days,
  line: followUpOf(followUpBody()).line,
  command,
});

// Runs `command` as the worker's execute node does and returns what apply reads.
function ranIn(t, followUp) {
  const dir = scratch(t, "follow-up-apply-");
  writeFileSync(queuePath(dir), `${JSON.stringify({ followUps: [followUp] })}\n`);
  executeCommand({ dir, cwd: dir });
  return {
    dir,
    ran: new Map(Object.entries(readJson(ranPath(dir))).map(([issue, one]) => [Number(issue), one])),
    outputs: new Map([[121, readFileSync(outputPath(dir, 121), "utf8")]]),
  };
}

const asker = (result = { asked: true, parked: true, problem: "" }) => {
  const asks = [];
  return { asks, ask: (args) => (asks.push(args), result) };
};

const apply = (github, { followUp, dir, ran, outputs }, verdict, { ask, askAfterDays = 14 } = {}) =>
  applyVerdicts(github.run, {
    repository: "o/r",
    queue: { repository: "o/r", base: BASE, askAfterDays, followUps: [followUp] },
    ran,
    outputs,
    verdicts: [{ issue: 121, ...verdict }],
    runId: "run-1",
    scratch: dir,
    ask: ask ?? asker().ask,
    cwd: dir,
    now: NOW,
  });

const SIX_RUNS = "echo 'Daily review, evening of 2026-12-17'; echo 'working runs: 6'; echo 'pick timeouts: 0'";
const TWO_TIMEOUTS = "echo 'Daily review, evening of 2026-12-17'; echo 'working runs: 5'; echo 'pick timeouts: 2'";
const QUIET = "echo 'Daily review, evening of 2026-12-17'; echo 'working runs: 0'; echo 'pick timeouts: 0'";

test("E4: output that shows the result closes the follow-up with a comment that quotes the command and the output, and asks nobody", (t) => {
  const followUp = dueFollowUp(SIX_RUNS);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub();
  const { ask, asks } = asker();
  const verdict = { verdict: "shown", evidence: "working runs: 6\npick timeouts: 0", reason: "six working runs and no pick timeouts" };

  const written = apply(github, made, verdict, { ask });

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

test("E5: output that shows the result missed leaves the follow-up open and asks the owner, quoting the line and the output", (t) => {
  const followUp = dueFollowUp(TWO_TIMEOUTS, 3);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub();
  const { ask, asks } = asker();
  const verdict = { verdict: "missed", evidence: "working runs: 5\npick timeouts: 2", reason: "a busy evening with two pick timeouts" };

  const written = apply(github, made, verdict, { ask });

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

test("E4: output that cannot show the result yet, such as a quiet evening, writes nothing and leaves the follow-up for the next day", (t) => {
  const followUp = dueFollowUp(QUIET, 2);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub();
  const { ask, asks } = asker();

  const written = apply(github, made, { verdict: "not-yet", evidence: "", reason: "only a quiet evening, with no working runs" }, { ask });

  assert.deepEqual(written.waiting, [{ issue: 121, reason: "only a quiet evening, with no working runs" }]);
  assert.deepEqual([github.posted, github.closed, asks], [[], [], []]);
});

test("a follow-up still not shown after 14 days asks the owner, and 13 days does not", (t) => {
  const quiet = (days) => dueFollowUp(QUIET, days);
  const verdict = { verdict: "not-yet", evidence: "working runs: 0", reason: "every evening so far was quiet" };
  const before = { followUp: quiet(13), ...ranIn(t, quiet(13)) };
  const waiting = asker();
  apply(fakeGitHub(), before, verdict, { ask: waiting.ask });
  assert.deepEqual(waiting.asks, []);

  const after = { followUp: quiet(14), ...ranIn(t, quiet(14)) };
  const github = fakeGitHub();
  const asking = asker();
  const written = apply(github, after, verdict, { ask: asking.ask });
  assert.deepEqual(written.asked, [{ issue: 121, why: "overdue", recorded: true }]);
  assert.match(asking.asks[0].question, /waited 14 days since #200 closed, and no run of its command has printed output that can show its result/u);
  assert.ok(asking.asks[0].question.includes(LINE));
  assert.deepEqual(github.closed, [], "waiting out the days never closes the follow-up");
  assert.equal(actionOf({ days: 14 }, { verdict: "not-yet" }, 14).why, "overdue");
  assert.equal(actionOf({ days: 13 }, { verdict: "not-yet" }, 14).kind, "wait");
});

test("Keeps: a verdict that quotes output the command never printed writes nothing", (t) => {
  const followUp = dueFollowUp(TWO_TIMEOUTS);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub();
  const { ask, asks } = asker();
  const invented = { verdict: "shown", evidence: "working runs: 6\npick timeouts: 0", reason: "six working runs and no pick timeouts" };

  assert.throws(() => apply(github, made, invented, { ask }), /nothing was written: #121's excerpt is not in its command's output word for word/u);
  assert.deepEqual([github.posted, github.closed, asks], [[], [], []]);
});

test("a question the owner could not be asked leaves no record, so the next run asks again", (t) => {
  const followUp = dueFollowUp(TWO_TIMEOUTS);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub();
  const failing = asker({ asked: false, parked: false, problem: "the question was not asked: park refused" });

  const written = apply(github, made, { verdict: "missed", evidence: "pick timeouts: 2", reason: "two pick timeouts" }, { ask: failing.ask });

  assert.deepEqual(written.asked, [{ issue: 121, why: "missed", recorded: false }]);
  assert.deepEqual(github.posted, []);
  assert.deepEqual(written.problems, ["#121: the question was not asked: park refused"]);
});

test("a question that went on the issue instead of Archon is still recorded", (t) => {
  const followUp = dueFollowUp(TWO_TIMEOUTS);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub();
  const onIssue = asker({ asked: false, parked: true, problem: "the question went on the issue instead of to Archon: no run" });

  const written = apply(github, made, { verdict: "missed", evidence: "pick timeouts: 2", reason: "two pick timeouts" }, { ask: onIssue.ask });

  assert.equal(github.posted.length, 1);
  assert.equal(written.problems.length, 1);
});

test("a run that stopped after closing the issue finishes without commenting twice", (t) => {
  const followUp = dueFollowUp(SIX_RUNS);
  const made = { followUp, ...ranIn(t, followUp) };
  const earlier = comment(70, `${SHOWN.heading}\n\n${SHOWN.marker}\n\nclosed by an earlier run`);
  const github = fakeGitHub({ comments: { 121: [earlier] } });

  apply(github, made, { verdict: "shown", evidence: "working runs: 6", reason: "six working runs" });

  assert.deepEqual(github.posted, []);
  assert.deepEqual(github.closed, [121]);
});

test("a Project that will not take Done leaves the issue closed and names what to finish", (t) => {
  const followUp = dueFollowUp(SIX_RUNS);
  const made = { followUp, ...ranIn(t, followUp) };
  const github = fakeGitHub({ failProject: true });

  const written = apply(github, made, { verdict: "shown", evidence: "working runs: 6", reason: "six working runs" });

  assert.deepEqual(github.closed, [121]);
  assert.match(written.problems[0], /^#121 was not set to Done on its Project: /u);
});
