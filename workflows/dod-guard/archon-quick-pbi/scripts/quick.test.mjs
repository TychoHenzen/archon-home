import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { deliveryTarget, nextRound, settled, stoppedStage, summary } from "./quick.mjs";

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
  assert.match(forced.blocked, /after its last answer round: 1\. Which store\?$/u);
  const done = { state: "done", questions: "", summary: "s" };
  const unwritten = settled({ stage: "interview", final: false, result: done, problem: "it wrote no PBI file" });
  assert.deepEqual([unwritten.state, unwritten.blocked], ["blocked", "the interview finished, but it wrote no PBI file"]);
  assert.equal(settled({ stage: "interview", final: false, result: done }).state, "done");
  const empty = settled({ stage: "refine", final: false, result: { state: "questions", questions: " ", summary: "s" } });
  assert.match(empty.blocked, /declared questions but wrote none/u);
});

const done = { state: "done", blocked: "" };
const filed = { state: "filed", issue: 7, refine: true, url: "u7", reason: "filed as #7 in Backlog" };
const todo = { state: "given", issue: 12, refine: false, url: "u12", reason: "#12 is in Todo" };
const backlog = { state: "given", issue: 12, refine: true, url: "u12", reason: "#12 is in Backlog, so it is refined first" };

test("stoppedStage names the first front-half stage that did not finish", () => {
  assert.deepEqual(stoppedStage({}), { stage: "interview", reason: "the interview did not settle" });
  const blocked = { state: "blocked", blocked: "two answers were not enough" };
  assert.deepEqual(stoppedStage({ interview: blocked }), { stage: "interview", reason: "two answers were not enough" });
  assert.deepEqual(stoppedStage({ interview: done }), { stage: "filing", reason: "the filing did not finish" });
  const failed = { state: "failed", issue: 7, refine: false, url: "", reason: "HTTP 403" };
  assert.equal(stoppedStage({ interview: done, filing: failed }).reason, "HTTP 403");
  assert.deepEqual(stoppedStage({ interview: done, filing: filed }), {
    stage: "refinement",
    reason: "refinement of #7 did not finish",
  });
  assert.equal(stoppedStage({ interview: done, filing: filed, refine: done }), null);
});

test("stoppedStage skips the interview for a given issue, and refinement for one past Backlog", () => {
  assert.equal(stoppedStage({ given: "12" }).stage, "filing");
  assert.equal(stoppedStage({ given: "12", filing: todo }), null);
  assert.equal(stoppedStage({ given: "12", filing: backlog }).stage, "refinement");
  assert.equal(stoppedStage({ given: "12", filing: backlog, refine: done }), null);
});

test("deliveryTarget delivers the run's issue once it is filed and refined, or given past Backlog", () => {
  assert.deepEqual(deliveryTarget({ given: "12", filing: todo }), { deliver: true, issue: 12, why: "#12 is in Todo" });
  const refined = deliveryTarget({ given: "12", filing: backlog, refine: done });
  assert.deepEqual(refined, { deliver: true, issue: 12, why: "#12 is refined" });
  const ready = deliveryTarget({ given: "", interview: done, filing: filed, refine: done });
  assert.deepEqual(ready, { deliver: true, issue: 7, why: "#7 is refined" });
  const blocked = deliveryTarget({ given: "", interview: done, filing: filed, refine: { state: "blocked", blocked: "no labels" } });
  assert.deepEqual(blocked, { deliver: false, issue: 7, why: "refinement: no labels" });
  const unread = deliveryTarget({ given: "12" });
  assert.deepEqual(unread, { deliver: false, issue: 12, why: "filing: the filing did not finish" });
});

test("summary reports a closed-as-completed issue as delivered, and otherwise the last step", () => {
  const stages = { interview: done, filing: filed, refine: done };
  const checked = { repository: "o/r", issue: "", problem: "" };
  const merged = summary({
    checked,
    stages,
    steps: [{ owner: "complete-pr", outcome: "advanced", blocked: "", summary: "merged" }],
    issueState: { number: 7, url: "u", state: "CLOSED", stateReason: "COMPLETED" },
  });
  assert.equal(merged.delivered, true);
  assert.equal(merged.ended, "merged");
  const parked = summary({
    checked,
    stages,
    steps: [{ owner: "review-pr", outcome: "blocked", blocked: "checks red", summary: "s" }],
    issueState: { number: 7, url: "u", state: "OPEN", stateReason: null },
  });
  assert.deepEqual([parked.delivered, parked.ended, parked.reason], [false, "delivery", "review-pr blocked: checks red"]);
  const given = summary({ checked: { ...checked, issue: "12" }, stages: { filing: todo }, steps: [], issueState: null });
  assert.deepEqual([given.ended, given.issue, given.reason, given.url], ["delivery", 12, "no step ran", "u12"]);
  const unfiled = summary({ checked, stages: { interview: done, filing: { ...filed, state: "failed", reason: "HTTP 403" } }, steps: [], issueState: null });
  assert.deepEqual([unfiled.ended, unfiled.issue, unfiled.reason], ["filing", 7, "HTTP 403"]);
});

test("summary ends at preflight when preflight recorded a problem or wrote no record", () => {
  const refused = summary({
    checked: { repository: "", issue: "12", problem: "no GitHub remote" },
    stages: {},
    steps: [],
    issueState: null,
  });
  assert.deepEqual(
    [refused.delivered, refused.ended, refused.reason, refused.issue],
    [false, "preflight", "no GitHub remote", 12],
  );
  const unwritten = summary({ checked: null, stages: {}, steps: [], issueState: null });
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
  const report = quick("report", `--dir=${join(dir, "quick-pbi")}`, `--history=${join(dir, "none.json")}`);
  assert.equal(report.status, 0, report.stderr);
  const ended = JSON.parse(report.stdout);
  assert.deepEqual([ended.delivered, ended.ended], [false, "preflight"]);
  assert.match(ended.reason, /is not a checkout of a GitHub repository/u);
});

test("round and settle keep the transcript across passes and settle the last pass", (t) => {
  const dir = scratch(t, "quick-pbi-round-");
  const first = JSON.parse(quick("round", "--stage=interview", "--cap=1", `--dir=${dir}`, "--asked=", "--answer=").stdout);
  assert.deepEqual(first, { answers: 0, final: false, transcript: "" });
  const second = quick("round", "--stage=interview", "--cap=1", `--dir=${dir}`, "--asked=1. Which?", "--answer=1A");
  const round = JSON.parse(second.stdout);
  assert.deepEqual([round.answers, round.final], [1, true]);
  assert.match(readFileSync(round.transcript, "utf8"), /## Round 1\n\n### Questions\n\n1\. Which\?\n\n### Answer\n\n1A/u);
  const pbi = join(dir, "pbi.md");
  const result = JSON.stringify({ state: "done", questions: "", blocked: "", summary: "settled" });
  const settle = () => quick("settle", "--stage=interview", `--dir=${dir}`, "--final=true", `--result=${result}`, `--pbi=${pbi}`);
  assert.equal(JSON.parse(settle().stdout).blocked, "the interview finished, but it wrote no PBI file");
  writeFileSync(pbi, "# Add dark mode\n\n## Idea\n\nA dark theme.\n\n## Context\n\n### Request\n\n> dark mode\n");
  assert.equal(settle().status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "interview.json"), "utf8")).state, "done");
});

test("preflight refuses an issue input that is not an issue number before it reads anything", () => {
  const run = quick("preflight", "--dir=.", "--issue=#7");
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--input issue must be an issue number, not #7/u);
});
