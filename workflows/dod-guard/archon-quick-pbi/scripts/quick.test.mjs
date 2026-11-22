import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { captureVerdict, deliveryTarget, nextRound, settled, stoppedStage, summary } from "./quick.mjs";

const QUICK = fileURLToPath(new URL("./quick.mjs", import.meta.url));
const quick = (...args) => spawnSync(process.execPath, [QUICK, ...args], { encoding: "utf8" });

test("nextRound counts a round only when the previous pass asked, and turns final at the cap", () => {
  assert.deepEqual(nextRound({ answers: 0, asked: "", cap: 2 }), { answered: false, answers: 0, final: false });
  assert.deepEqual(nextRound({ answers: 0, asked: "1. Which?", cap: 2 }), { answered: true, answers: 1, final: false });
  assert.deepEqual(nextRound({ answers: 1, asked: "1. Which?", cap: 2 }), { answered: true, answers: 2, final: true });
  assert.equal(nextRound({ answers: 0, asked: "", cap: 0 }).final, true);
});

test("settled blocks a final pass that still asks, and a done pass without its file", () => {
  const asking = { state: "questions", questions: "1. Which store?\n2. How big?", summary: "s" };
  assert.equal(settled({ stage: "interview", final: false, result: asking }).state, "questions");
  const forced = settled({ stage: "interview", final: true, result: asking });
  assert.equal(forced.state, "blocked");
  assert.equal(forced.questions, "");
  assert.match(forced.blocked, /after its last answer round: 1\. Which store\?$/u);
  const done = { state: "done", questions: "", summary: "s" };
  assert.equal(settled({ stage: "interview", final: false, result: done, produced: false }).state, "blocked");
  assert.equal(settled({ stage: "interview", final: false, result: done, produced: true }).state, "done");
  const empty = settled({ stage: "refine", final: false, result: { state: "questions", questions: " ", summary: "s" } });
  assert.match(empty.blocked, /declared questions but wrote none/u);
});

test("captureVerdict delivers only a capture of exactly one issue with nothing left over", () => {
  const one = { issues: [{ number: 7 }], remainder: "" };
  assert.deepEqual(captureVerdict(one), { state: "one", issue: 7, reason: "captured as #7" });
  const split = captureVerdict({ issues: [{ number: 7 }, { number: 8 }], remainder: "" });
  assert.deepEqual(split, { state: "split", issue: null, reason: "capture filed #7, #8" });
  const rest = captureVerdict({ issues: [{ number: 7 }], remainder: "also a dark mode\nmore" });
  assert.equal(rest.reason, "capture filed #7; text that fits no feature: also a dark mode");
  assert.equal(captureVerdict({ issues: [], remainder: "" }).state, "failed");
});

const done = { state: "done", blocked: "" };
const captured = { state: "one", issue: 7, reason: "captured as #7" };

test("stoppedStage names the first front-half stage that did not finish", () => {
  assert.deepEqual(stoppedStage({}), { stage: "interview", reason: "the interview did not settle" });
  const blocked = { state: "blocked", blocked: "two answers were not enough" };
  assert.deepEqual(stoppedStage({ interview: blocked }), { stage: "interview", reason: "two answers were not enough" });
  const split = { state: "split", issue: null, reason: "capture filed #7, #8" };
  assert.equal(stoppedStage({ interview: done, capture: split }).reason, "capture filed #7, #8");
  assert.deepEqual(stoppedStage({ interview: done, capture: captured }), {
    stage: "refinement",
    reason: "refinement of #7 did not finish",
  });
  assert.equal(stoppedStage({ interview: done, capture: captured, refine: done }), null);
});

test("deliveryTarget delivers a given issue, or the captured one once it is refined", () => {
  assert.deepEqual(deliveryTarget({ given: "12" }), { deliver: true, issue: 12, why: "delivering the given issue #12" });
  const ready = deliveryTarget({ given: "", interview: done, capture: captured, refine: done });
  assert.deepEqual(ready, { deliver: true, issue: 7, why: "#7 is refined" });
  const blocked = deliveryTarget({ given: "", interview: done, capture: captured, refine: { state: "blocked", blocked: "no labels" } });
  assert.deepEqual(blocked, { deliver: false, issue: 7, why: "refinement: no labels" });
});

test("summary reports a closed-as-completed issue as delivered, and otherwise the last step", () => {
  const stages = { interview: done, capture: captured, refine: done };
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
  const given = summary({ checked: { ...checked, issue: "12" }, stages: {}, steps: [], issueState: null });
  assert.deepEqual([given.ended, given.issue, given.reason], ["delivery", 12, "no step ran"]);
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
  const contract = join(dir, "contract.md");
  writeFileSync(contract, "# Contract\n");
  const result = JSON.stringify({ state: "done", questions: "", blocked: "", summary: "settled" });
  const settle = quick("settle", "--stage=interview", `--dir=${dir}`, "--final=true", `--result=${result}`, `--requires=${contract}`);
  assert.equal(settle.status, 0, settle.stderr);
  assert.equal(JSON.parse(readFileSync(join(dir, "interview.json"), "utf8")).state, "done");
});

test("preflight refuses an issue input that is not an issue number before it reads anything", () => {
  const run = quick("preflight", "--dir=.", "--issue=#7");
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--input issue must be an issue number, not #7/u);
});
