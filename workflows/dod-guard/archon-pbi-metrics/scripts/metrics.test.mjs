import assert from "node:assert/strict";
import { test } from "node:test";
import {
  issueOf,
  judgeInstrument,
  mergedOutput,
  readPulls,
  readRuns,
  recordOutput,
  recordsOf,
  runsByIssue,
  sinceTime,
  testValueOutput,
} from "./metrics.mjs";

const FROM = Date.parse("2026-12-01T00:00:00Z");
const RUN_A = "11111111-1111-4111-8111-111111111111";
const RUN_B = "22222222-2222-4222-8222-222222222222";
const RUN_C = "33333333-3333-4333-8333-333333333333";

const pull = (number, { issue = number, state = "OPEN", created = "2026-12-02T10:00:00Z", merged = null, closed = null, ...rest } = {}) => ({
  number,
  url: `https://github.com/o/r/pull/${number}`,
  state,
  createdAt: created,
  mergedAt: merged,
  closedAt: closed ?? merged,
  headRefName: `codex/${issue}-some-work`,
  isCrossRepository: false,
  ...rest,
});

const queueRun = (id, workflow, issue, started) => ({
  id,
  workflow_name: workflow,
  started_at: started,
  nodes: [{ nodeId: "pick", output: JSON.stringify({ state: issue === null ? "idle" : "picked", issue, reason: "Todo" }) }],
});

const named = (records, name) => records.filter((record) => record.name === name);
const record = (pulls, runs = new Map()) => recordsOf({ repository: "o/r", pulls, runs, from: FROM });

test("an open delivery pull request counts as opened and not abandoned, with no merge rate yet", () => {
  const records = record([pull(12)]);
  assert.deepEqual(named(records, "sdlc.prs_opened"), [
    { name: "sdlc.prs_opened", kind: "count", unit: "prs", value: 1, at: "2026-12-02T10:00:00Z", subject: "https://github.com/o/r/pull/12" },
  ]);
  assert.equal(named(records, "sdlc.prs_abandoned")[0].value, 0);
  assert.deepEqual(named(records, "sdlc.prs_merged"), []);
  assert.deepEqual(named(records, "sdlc.pr_merge_rate"), []);
});

test("a merged pull request counts as merged at its merge time and scores 1 on the merge rate", () => {
  const records = record([pull(12, { state: "MERGED", merged: "2026-12-03T08:00:00Z" })]);
  assert.deepEqual(
    named(records, "sdlc.prs_merged").map(({ value, at }) => ({ value, at })),
    [{ value: 1, at: "2026-12-03T08:00:00Z" }],
  );
  assert.deepEqual(
    named(records, "sdlc.pr_merge_rate").map(({ kind, unit, value }) => ({ kind, unit, value })),
    [{ kind: "score", unit: "ratio", value: 1 }],
  );
  assert.equal(named(records, "sdlc.prs_abandoned")[0].value, 0);
});

test("a pull request closed without merging counts as abandoned at its close and scores 0 on the merge rate", () => {
  const records = record([pull(12, { state: "CLOSED", closed: "2026-12-04T09:00:00Z" })]);
  assert.deepEqual(
    named(records, "sdlc.prs_abandoned").map(({ value, at }) => ({ value, at })),
    [{ value: 1, at: "2026-12-04T09:00:00Z" }],
  );
  assert.equal(named(records, "sdlc.pr_merge_rate")[0].value, 0);
  assert.deepEqual(named(records, "sdlc.prs_merged"), []);
});

test("a pull request from another branch or from a fork counts in no metric", () => {
  const byHand = pull(20, { headRefName: "fix/a-typo" });
  const fork = pull(21, { isCrossRepository: true });
  assert.equal(issueOf(byHand), null);
  assert.equal(issueOf(fork), null);
  assert.deepEqual(record([byHand, fork]), []);
});

test("an issue is built when its first pull request opened and merged when one of them merged", () => {
  const abandoned = pull(30, { issue: 7, state: "CLOSED", created: "2026-12-02T10:00:00Z", closed: "2026-12-02T12:00:00Z" });
  const landed = pull(31, { issue: 7, state: "MERGED", created: "2026-12-03T10:00:00Z", merged: "2026-12-05T10:00:00Z" });
  const records = record([landed, abandoned]);
  assert.deepEqual(named(records, "sdlc.issues_built"), [
    { name: "sdlc.issues_built", kind: "count", unit: "issues", value: 1, at: "2026-12-02T10:00:00Z", subject: "github.com/o/r#7" },
  ]);
  assert.deepEqual(
    named(records, "sdlc.issues_merged").map(({ value, at, subject }) => ({ value, at, subject })),
    [{ value: 1, at: "2026-12-05T10:00:00Z", subject: "github.com/o/r#7" }],
  );
});

test("an issue with no merged pull request is built and not merged", () => {
  const records = record([pull(12)]);
  assert.equal(named(records, "sdlc.issues_built").length, 1);
  assert.deepEqual(named(records, "sdlc.issues_merged"), []);
});

test("a pull request with nothing in the window is left out, and one merged in it keeps its older opening", () => {
  const before = pull(40, { state: "MERGED", created: "2026-11-01T00:00:00Z", merged: "2026-11-02T00:00:00Z" });
  const straddling = pull(41, { state: "MERGED", created: "2026-11-20T00:00:00Z", merged: "2026-12-02T00:00:00Z" });
  const records = record([before, straddling]);
  assert.deepEqual(
    named(records, "sdlc.prs_opened").map(({ subject, at }) => ({ subject, at })),
    [{ subject: "https://github.com/o/r/pull/41", at: "2026-11-20T00:00:00Z" }],
  );
  assert.deepEqual(named(records, "sdlc.issues_built").map(({ subject }) => subject), ["github.com/o/r#41"]);
});

test("a pull request GitHub reports merged without a time refuses the run", () => {
  assert.throws(() => record([pull(12, { state: "MERGED" })]), /pull\/12 merged without a time/u);
});

test("a record names the queue runs that worked its issue, oldest first, and none when Archon lists none", () => {
  const runs = runsByIssue([
    queueRun(RUN_B, "pbi-merge-queue", 12, "2026-12-03T00:00:00Z"),
    queueRun(RUN_A, "pbi-build-queue", 12, "2026-12-02T00:00:00Z"),
    queueRun(RUN_C, "pbi-build-queue", null, "2026-12-02T06:00:00Z"),
  ]);
  const records = record([pull(12), pull(13)], runs);
  const of = (subject) => records.filter((entry) => entry.subject === subject);
  assert.deepEqual(of("https://github.com/o/r/pull/12").map((entry) => entry.runs), [[RUN_A, RUN_B], [RUN_A, RUN_B]]);
  assert.deepEqual(of("github.com/o/r#12")[0].runs, [RUN_A, RUN_B]);
  assert.ok(of("https://github.com/o/r/pull/13").every((entry) => !("runs" in entry)));
});

test("a run that has ended is read from its report's roots, and one still going from its pick", () => {
  const node = (nodeId, output) => ({ nodeId, output: JSON.stringify(output) });
  const run = (id, nodes) => ({ id, workflow_name: "pbi-build-queue", started_at: "2026-12-02T00:00:00Z", nodes });
  const picked = (issue) => ({ state: "picked", issue, reason: "Todo" });
  const ended = run(RUN_A, [node("roots.pick", picked(9)), node("report", { state: "picked", issue: 9, reason: "moved", roots: [7, 8, 9] })]);
  const going = run(RUN_B, [node("roots.pick", picked(7)), { nodeId: "report", state: "pending" }]);
  const idle = run(RUN_C, [node("pick", { state: "idle", issue: null, reason: "none" }), node("report", { state: "idle", issue: null, reason: "none", roots: [] })]);
  assert.deepEqual([...runsByIssue([ended, going, idle])], [
    [7, [RUN_A, RUN_B]],
    [8, [RUN_A]],
    [9, [RUN_A]],
  ]);
});

test("only a queue run that picked an issue counts, whatever else the listing holds", () => {
  const runs = runsByIssue([
    queueRun(RUN_A, "worktree-cleanup", 12, "2026-12-02T00:00:00Z"),
    { id: RUN_B, workflow_name: "pbi-build-queue", started_at: "2026-12-02T00:00:00Z", nodes: [{ nodeId: "pick", output: "not json" }] },
    { id: RUN_C, workflow_name: "pbi-build-queue", started_at: "2026-12-02T00:00:00Z" },
  ]);
  assert.equal(runs.size, 0);
});

// The worker run does the queue's sessions and its report lists the root, so
// the issue's record names it as well as the tick that started it.
test("a queue's worker run counts for its issue beside its tick", () => {
  const report = { state: "picked", issue: 12, reason: "Todo", roots: [12] };
  const worker = (id, workflow, started) => ({
    id,
    workflow_name: workflow,
    started_at: started,
    nodes: [{ nodeId: "report", output: JSON.stringify(report) }],
  });
  const runs = runsByIssue([
    worker(RUN_C, "pbi-merge-work", "2026-12-03T00:00:00Z"),
    queueRun(RUN_A, "pbi-build-queue", 12, "2026-12-02T00:00:00Z"),
    worker(RUN_B, "pbi-build-work", "2026-12-02T00:01:00Z"),
  ]);
  assert.deepEqual([...runs], [[12, [RUN_A, RUN_B, RUN_C]]]);
});

test("an issue worked by more runs than a record may name keeps its newest twenty", () => {
  const id = (index) => `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const many = Array.from({ length: 25 }, (_, index) => queueRun(id(index), "pbi-build-queue", 12, new Date(FROM + index * 1000).toISOString()));
  const kept = runsByIssue(many).get(12);
  assert.equal(kept.length, 20);
  assert.equal(kept[0], id(5));
  assert.equal(kept.at(-1), id(24));
});

test("the record node reports what it counted and whether the run listing was complete", () => {
  const pulls = [pull(12, { state: "MERGED", merged: "2026-12-03T08:00:00Z" }), pull(13), pull(20, { headRefName: "fix/a-typo" })];
  const runs = runsByIssue([queueRun(RUN_A, "pbi-build-queue", 12, "2026-12-02T00:00:00Z")]);
  const output = recordOutput({ repository: "o/r", pulls, runs, from: FROM, listed: 1 });
  assert.equal(output.pull_requests, 2);
  assert.equal(output.issues, 2);
  assert.equal(output.since, "2026-12-01T00:00:00.000Z");
  assert.equal(output.runs_complete, true);
  assert.equal(output.attributed, output.metrics.filter((entry) => entry.subject.endsWith("12")).length);
  assert.equal(recordOutput({ repository: "o/r", pulls, runs, from: FROM, listed: 3000 }).runs_complete, false);
});

test("since reads a number of days or an ISO time and refuses anything else", () => {
  const now = Date.parse("2026-12-11T00:00:00Z");
  assert.equal(sinceTime("7d", now), Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(sinceTime("2026-12-01", now), FROM);
  assert.throws(() => sinceTime("last week", now), /since must be an ISO date or time/u);
});

test("the pull requests are read once, for every state, from the day the window starts", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(" "));
    return JSON.stringify([pull(12)]);
  };
  assert.deepEqual(readPulls(gh, "o/r", FROM), [pull(12)]);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^pr list --repo o\/r --state all --search updated:>=2026-12-01 --limit 1000 --json /u);
});

test("a read that returns as many pull requests as it asked for refuses, since more may exist", () => {
  const full = JSON.stringify(Array.from({ length: 1000 }, (_, index) => pull(index + 1)));
  assert.throws(() => readPulls(() => full, "o/r", FROM), /1000 or more pull requests updated since 2026-12-01/u);
});

test("the runs come from Archon's verbose listing of the working folder's project", () => {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args].join(" "));
    return { status: 0, stdout: JSON.stringify({ runs: [queueRun(RUN_A, "pbi-build-queue", 12, "2026-12-02T00:00:00Z")] }), stderr: "" };
  };
  assert.equal(readRuns(run).length, 1);
  assert.deepEqual(calls, ["archon workflow runs --json --verbose --limit 3000"]);
  const refused = () => ({ status: 0, stdout: JSON.stringify({ ok: false, error: "not a git repository" }), stderr: "" });
  assert.throws(() => readRuns(refused), /archon workflow runs failed: not a git repository/u);
});

test("the judge fans out over the delivery pull requests merged in the window, each with its runs", () => {
  const pulls = [
    pull(12, { state: "MERGED", merged: "2026-12-03T08:00:00Z" }),
    pull(13, { state: "MERGED", created: "2026-11-01T00:00:00Z", merged: "2026-11-02T00:00:00Z" }),
    pull(14),
    pull(20, { headRefName: "fix/a-typo", state: "MERGED", merged: "2026-12-03T08:00:00Z" }),
  ];
  const runs = new Map([[12, [RUN_A]]]);
  assert.deepEqual(mergedOutput({ pulls, runs, from: FROM }), {
    prs: [{ url: "https://github.com/o/r/pull/12", merged_at: "2026-12-03T08:00:00Z", runs: [RUN_A] }],
    urls: ["https://github.com/o/r/pull/12"],
  });
});

const verdict = (...protects) => ({ tests: protects.map((value, index) => ({ file: "a.test.mjs", name: `t${index}`, protects: value, reason: "r" })) });
const MERGED = [
  { url: "https://github.com/o/r/pull/12", merged_at: "2026-12-03T08:00:00Z", runs: [RUN_A] },
  { url: "https://github.com/o/r/pull/15", merged_at: "2026-12-04T08:00:00Z", runs: [] },
];

test("the judge's verdicts become the tests each pull request added and those that protect nothing", () => {
  const { metrics, skipped } = testValueOutput(MERGED, [verdict(true, false, false), verdict()], "test-value-judge:archon-0.18.0");
  assert.deepEqual(skipped, []);
  assert.deepEqual(metrics[0], {
    kind: "count",
    unit: "tests",
    subject: "https://github.com/o/r/pull/12",
    at: "2026-12-03T08:00:00Z",
    instrument: "test-value-judge:archon-0.18.0",
    instrument_node: "judge",
    runs: [RUN_A],
    name: "sdlc.tests_added",
    value: 3,
  });
  assert.deepEqual(
    metrics.map(({ name, value }) => [name, value]),
    [
      ["sdlc.tests_added", 3],
      ["sdlc.tests_unprotective", 2],
      ["sdlc.tests_added", 0],
      ["sdlc.tests_unprotective", 0],
    ],
  );
  assert.ok(!("runs" in metrics[2]));
});

test("a pull request whose judge did not complete makes no record and is listed as skipped", () => {
  const failed = { archon_failed: true, status: "failed", error: "repo.file refused" };
  const { metrics, skipped } = testValueOutput(MERGED, [failed, verdict(true)], "j");
  assert.deepEqual(skipped, [{ url: "https://github.com/o/r/pull/12", error: "failed: repo.file refused" }]);
  assert.deepEqual(metrics.map(({ subject }) => subject), ["https://github.com/o/r/pull/15", "https://github.com/o/r/pull/15"]);
});

test("verdicts that do not match the pull requests refuse the run", () => {
  assert.throws(() => testValueOutput(MERGED, [verdict(true)], "j"), /reported 1 results for 2 pull requests/u);
  assert.throws(() => testValueOutput(MERGED, "nothing", "j"), /reported no results for 2 pull requests/u);
  assert.throws(() => testValueOutput(MERGED, [verdict(true), { verdict: "fine" }], "j"), /pull\/15 carries no tests/u);
});

test("the judge is named by Archon's version, and a version Archon does not report refuses", () => {
  const says = (stdout, status = 0) => () => ({ status, stdout, stderr: "" });
  assert.equal(judgeInstrument(says("Archon CLI v0.18.0\n  Platform: win32-x64\n")), "test-value-judge:archon-0.18.0");
  assert.throws(() => judgeInstrument(says("", 1)), /did not report a version/u);
});
