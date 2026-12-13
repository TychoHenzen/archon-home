import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { nextRound, refineHold, settled, endedEarly, summary } from "./quick.mjs";

const QUICK = fileURLToPath(new URL("./quick.mjs", import.meta.url));
const quick = (...args) => spawnSync(process.execPath, [QUICK, ...args], { encoding: "utf8" });

test("nextRound counts a round only when the previous pass asked, and turns final at the cap", () => {
  assert.deepEqual(nextRound({ answers: 0, asked: "", cap: 2 }), { answered: false, answers: 0, final: false });
  assert.deepEqual(nextRound({ answers: 0, asked: "1. Which?", cap: 2 }), { answered: true, answers: 1, final: false });
  assert.deepEqual(nextRound({ answers: 1, asked: "1. Which?", cap: 2 }), { answered: true, answers: 2, final: true });
  assert.equal(nextRound({ answers: 0, asked: "", cap: 0 }).final, true);
});

test("settled blocks a final pass that still asks, and a done pass whose file has a problem", () => {
  const asking = { state: "questions", questions: "1. Which store?\n2. How big?", summary: "s" };
  assert.equal(settled({ stage: "interview", final: false, result: asking }).state, "questions");
  const forced = settled({ stage: "interview", final: true, result: asking });
  assert.equal(forced.state, "blocked");
  assert.equal(forced.questions, "");
  assert.match(forced.blocked, /after its last round of answers: 1\. Which store\?$/u);
  const done = { state: "done", questions: "", summary: "s" };
  const unwritten = settled({ stage: "interview", final: false, result: done, problem: "it wrote no PBI file" });
  assert.deepEqual([unwritten.state, unwritten.blocked], ["blocked", "The interview finished, but it wrote no PBI file."]);
  assert.equal(settled({ stage: "interview", final: false, result: done }).state, "done");
  const empty = settled({ stage: "refine", final: false, result: { state: "questions", questions: " ", summary: "s" } });
  assert.match(empty.blocked, /said it had questions for you but did not write any/u);
});

const done = { state: "done", blocked: "" };
const filed = { state: "filed", issue: 7, refine: true, url: "u7", reason: "filed as #7 in Backlog" };
const todo = { state: "given", issue: 12, refine: false, url: "u12", reason: "#12 is in Todo" };
const backlog = { state: "given", issue: 12, refine: true, url: "u12", reason: "#12 is in Backlog, so it is refined first" };

test("endedEarly names the first front-half stage that did not finish", () => {
  assert.deepEqual(endedEarly({}), { ended: "interview", reason: "the interview did not settle" });
  const blocked = { state: "blocked", blocked: "two answers were not enough" };
  assert.deepEqual(endedEarly({ interview: blocked }), { ended: "interview", reason: "two answers were not enough" });
  assert.deepEqual(endedEarly({ interview: done }), { ended: "filing", reason: "the filing did not finish" });
  const failed = { state: "failed", issue: 7, refine: false, url: "", reason: "HTTP 403" };
  assert.equal(endedEarly({ interview: done, filing: failed }).reason, "HTTP 403");
  assert.deepEqual(endedEarly({ interview: done, filing: filed }), {
    ended: "refinement",
    reason: "refinement of #7 did not finish",
  });
  assert.equal(endedEarly({ interview: done, filing: filed, refine: done }), null);
});

test("endedEarly skips the interview for a given issue, and refinement for one past Backlog", () => {
  assert.equal(endedEarly({ given: "12" }).ended, "filing");
  assert.equal(endedEarly({ given: "12", filing: todo }), null);
  assert.equal(endedEarly({ given: "12", filing: backlog }).ended, "refinement");
  assert.equal(endedEarly({ given: "12", filing: backlog, refine: done }), null);
});

// refine-backlog-item may close the issue as done, a duplicate or obsolete
// once the person agrees. That is an ending of its own: the run hands nothing
// to the queues, and the report says what refinement found.
test("a refinement that closed the issue ends the run as closed, with what it found", () => {
  const closed = { state: "closed", blocked: "", summary: "closed as done: src/cli.ts:40 parses --retries\nmore" };
  assert.equal(settled({ stage: "refine", final: true, result: closed }).state, "closed");
  assert.deepEqual(endedEarly({ interview: done, filing: filed, refine: closed }), {
    ended: "closed",
    reason: "#7 was closed by refinement: closed as done: src/cli.ts:40 parses --retries",
  });
  const report = summary({
    checked: { repository: "o/r", issue: "12", problem: "" },
    stages: { filing: backlog, refine: closed },
    place: null,
  });
  assert.deepEqual([report.queued, report.ended, report.issue, report.url], [false, "closed", 12, "u12"]);
});

test("summary counts the run queued once the build or merge queue holds its issue", () => {
  const stages = { interview: done, filing: filed, refine: done };
  const checked = { repository: "o/r", issue: "", problem: "" };
  const queued = summary({ checked, stages, place: { at: "build", why: "Todo" } });
  assert.deepEqual(queued, { queued: true, ended: "queued", reason: "#7 waits for the build queue: Todo", issue: 7, url: "u7" });
  const held = summary({ checked, stages, place: { at: "held", why: "parked: no Effort label" } });
  assert.deepEqual([held.queued, held.ended], [false, "handoff"]);
  assert.equal(held.reason, "#7 is held, so no queue takes it: parked: no Effort label");
  const unrefined = summary({ checked, stages, place: { at: "refine", why: "no acceptance criteria" } });
  assert.match(unrefined.reason, /^#7 still waits for refinement, so the refine queue takes it/u);
  const given = summary({ checked: { ...checked, issue: "12" }, stages: { filing: todo }, place: { at: "merge", why: "reviewed" } });
  assert.deepEqual([given.queued, given.issue, given.reason, given.url], [true, 12, "#12 waits for the merge queue: reviewed", "u12"]);
  const unfiled = summary({ checked, stages: { interview: done, filing: { ...filed, state: "failed", reason: "HTTP 403" } }, place: null });
  assert.deepEqual([unfiled.queued, unfiled.ended, unfiled.issue, unfiled.reason], [false, "filing", 7, "HTTP 403"]);
});

test("summary ends at preflight when preflight recorded a problem or wrote no record", () => {
  const refused = summary({ checked: { repository: "", issue: "12", problem: "no GitHub remote" }, stages: {}, place: null });
  assert.deepEqual([refused.queued, refused.ended, refused.reason, refused.issue], [false, "preflight", "no GitHub remote", 12]);
  const unwritten = summary({ checked: null, stages: {}, place: null });
  assert.deepEqual([unwritten.ended, unwritten.issue], ["preflight", null]);
  assert.match(unwritten.reason, /preflight stopped/u);
});

test("preflight in a folder with no GitHub remote says so, and the report ends there", (t) => {
  const repo = initRepo(t, "quick-pbi-noremote-");
  const dir = scratch(t, "quick-pbi-artifacts-");
  const run = spawnSync(process.execPath, [QUICK, "preflight", `--dir=${dir}`, "--issue="], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /is not a checkout of a GitHub repository/u);
  const report = quick("report", `--dir=${join(dir, "quick-pbi")}`);
  assert.equal(report.status, 0, report.stderr);
  const ended = JSON.parse(report.stdout);
  assert.deepEqual([ended.queued, ended.ended], [false, "preflight"]);
  assert.match(ended.reason, /is not a checkout of a GitHub repository/u);
});

test("round and settle keep the transcript across passes and settle the last pass", (t) => {
  const dir = scratch(t, "quick-pbi-round-");
  const asked = join(dir, "asked.txt");
  const answer = join(dir, "answer.txt");
  writeFileSync(asked, "");
  writeFileSync(answer, "");
  const first = JSON.parse(quick("round", "--stage=interview", "--cap=1", `--dir=${dir}`, `--asked-file=${asked}`, `--answer-file=${answer}`).stdout);
  assert.deepEqual(first, { answers: 0, final: false, transcript: "" });
  writeFileSync(asked, "1. Which?");
  writeFileSync(answer, "1A");
  const second = quick("round", "--stage=interview", "--cap=1", `--dir=${dir}`, `--asked-file=${asked}`, `--answer-file=${answer}`);
  const round = JSON.parse(second.stdout);
  assert.deepEqual([round.answers, round.final], [1, true]);
  assert.match(readFileSync(round.transcript, "utf8"), /## Round 1\n\n### Questions\n\n1\. Which\?\n\n### Answer\n\n1A/u);
  const pbi = join(dir, "pbi.md");
  const result = join(dir, "interview-result.json");
  writeFileSync(result, JSON.stringify({ state: "done", questions: "", blocked: "", summary: "settled" }));
  const settle = () => quick("settle", "--stage=interview", `--dir=${dir}`, "--final=true", `--result=${result}`, `--pbi=${pbi}`);
  assert.equal(JSON.parse(settle().stdout).blocked, "The interview finished, but it wrote no PBI file.");
  writeFileSync(pbi, "# Add dark mode\n\n## Idea\n\nA dark theme.\n\n## Context\n\n### Request\n\n> dark mode\n");
  assert.equal(settle().status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "interview.json"), "utf8")).state, "done");
});

// Windows refuses a command line over 32,767 characters, and nothing bounds
// the questions a pass writes or the reply a person types, so round reads
// both from files.
test("round keeps questions and a reply over 40,000 characters, with spaces and a glob, byte for byte", (t) => {
  const dir = scratch(t, "quick-pbi-round-long-");
  const questions = `1. Which store?   *   (keep the spaces)\n${"Why? ".repeat(9000)}`;
  const reply = `1A  *  ${"yes   no ".repeat(6000)}`;
  assert.ok(questions.length > 40000 && reply.length > 40000);
  const asked = join(dir, "asked.txt");
  const answer = join(dir, "answer.txt");
  writeFileSync(asked, questions);
  writeFileSync(answer, reply);
  const result = quick("round", "--stage=interview", "--cap=2", `--dir=${dir}`, `--asked-file=${asked}`, `--answer-file=${answer}`);
  assert.equal(result.status, 0, result.stderr);
  const round = JSON.parse(result.stdout);
  assert.deepEqual([round.answers, round.final], [1, false]);
  const transcript = readFileSync(round.transcript, "utf8");
  assert.ok(transcript.includes(questions.trim()));
  assert.ok(transcript.includes(reply.trim()));
});

test("round stops on a named file that does not exist rather than reading it as an empty reply", (t) => {
  const dir = scratch(t, "quick-pbi-round-missing-");
  const result = quick("round", "--stage=interview", "--cap=2", `--dir=${dir}`, `--asked-file=${join(dir, "none.txt")}`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /none\.txt/u);
});

test("preflight refuses an issue input that is not an issue number before it reads anything", () => {
  const run = quick("preflight", "--dir=.", "--issue=#7");
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--input issue must be an issue number, not #7/u);
});

// A refinement that stops after its answer round is held quietly, never put
// to the owner as a "retry or done" question.
test("a refinement that stopped after its answer round is held with its own words", () => {
  assert.equal(
    refineHold(7, { blocked: "Q1 is still\nopen.", unblocks_when: "The owner answers Q1." }),
    "refining #7 stopped after its answer round: Q1 is still open.",
  );
  assert.equal(refineHold(7, {}), "refining #7 stopped after its answer round: it gave no reason");
});

test("in a spec repository the run counts as queued once the refine queue holds its issue", () => {
  const checked = { repository: "o/r", issue: "12", flow: "spec", problem: "" };
  const handed = { ...backlog, refine: false };
  const report = summary({ checked, stages: { filing: handed }, place: { at: "refine", why: "Backlog" } });
  assert.deepEqual(report, {
    queued: true,
    ended: "queued",
    reason: "#12 waits for the refine queue, which writes its spec and asks you to approve its examples: Backlog",
    issue: 12,
    url: "u12",
  });
  const held = summary({ checked, stages: { filing: handed }, place: { at: "held", why: "parked" } });
  assert.deepEqual([held.queued, held.ended], [false, "handoff"]);
  const plan = summary({ checked: { ...checked, flow: "plan" }, stages: { filing: todo }, place: { at: "refine", why: "Backlog" } });
  assert.deepEqual([plan.queued, plan.ended], [false, "handoff"]);
});
