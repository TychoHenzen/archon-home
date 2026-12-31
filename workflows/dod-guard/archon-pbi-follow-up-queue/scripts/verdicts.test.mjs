import assert from "node:assert/strict";
import { test } from "node:test";
import { checkVerdicts, printed } from "./verdicts.mjs";

const queue = { followUps: [{ issue: 121 }, { issue: 130 }] };
const OUTPUT = "Daily review 2026-12-17\n  working runs: 6\n  pick timeouts: 0\n";
const good = { exit: 0, timedOut: false, error: "" };
const check = (verdicts, over = {}) =>
  checkVerdicts(
    queue,
    { ran: new Map([[121, good], [130, good]]), outputs: new Map([[121, OUTPUT], [130, OUTPUT]]), ...over },
    verdicts,
  );
const shown = {
  issue: 121, verdict: "shown", evidence: "working runs: 6 pick timeouts: 0",
  reason: "six working runs and no pick timeouts",
};
const waiting = { issue: 130, verdict: "not-yet", evidence: "", reason: "a quiet evening" };

test("verdicts that cover every follow-up and quote the output pass, even across line breaks", () => {
  assert.deepEqual(check([shown, waiting]), []);
});

test("explicit omissions allow literal pieces only in their original order", () => {
  const excerpts = (evidence) => check([{ ...shown, evidence }, waiting]);
  assert.deepEqual(excerpts("Daily review 2026-12-17\n[...]\npick timeouts: 0"), []);
  for (const evidence of [
    "Daily review 2026-12-17\npick timeouts: 0",
    "Daily review 2026-12-17\n[...]\npick timeouts: 9",
    "pick timeouts: 0\n[...]\nDaily review 2026-12-17",
    "pick timeouts: 0\n[...]\npick timeouts: 0",
    "Daily review 2026-12-17\n[...]\n",
  ]) {
    assert.match(excerpts(evidence)[0], /not in its command's output word for word/u);
  }
});

test("evidence cannot truncate words or numbers, including at a marked gap", () => {
  const output = "preflight gates: -4\nunicode gates: −4\nmean time: 1.25\npick timeouts: 12\nfinal pick timeouts: 1";
  const excerpts = (evidence) => check([{ ...shown, evidence }, waiting], {
    outputs: new Map([[121, output]]),
  });
  for (const evidence of [
    "flight gates",
    "gates: 4",
    "unicode gates: 4",
    "mean time: 1",
    "timeouts: 2",
    "pick timeouts: 1\n[...]\nfinal",
    "preflight gates: -4\n[...]\nmean time: 1",
  ]) {
    assert.match(excerpts(evidence)[0], /not in its command's output word for word/u);
  }
  assert.deepEqual(excerpts("pick timeouts: 1"), []);
  assert.deepEqual(excerpts("unicode gates: −4"), []);
  assert.deepEqual(excerpts("preflight gates: -4\n[...]\npick timeouts: 1"), []);
});

test("every follow-up needs exactly one verdict, and no verdict names another issue", () => {
  assert.deepEqual(check([shown]), ["#130 has no verdict"]);
  assert.deepEqual(check([shown, shown, waiting]), ["#121 has two verdicts"]);
  assert.deepEqual(check([shown, waiting, { ...waiting, issue: 5 }]), ["a verdict names #5, which this run did not check"]);
  assert.deepEqual(check(undefined), ["verdicts.json has no verdicts list"]);
});

test("Keeps: a shown or missed verdict must quote the output word for word", () => {
  const invented = { ...shown, evidence: "working runs: 9 pick timeouts: 0" };
  assert.deepEqual(check([invented, waiting]), ["#121's excerpt is not in its command's output word for word"]);
  assert.deepEqual(check([{ ...shown, evidence: "  " }, waiting]), ["#121's shown verdict quotes no output"]);
  const long = { ...shown, evidence: "x".repeat(1501) };
  assert.match(check([long, waiting])[0], /excerpt is 1501 characters, over 1500/u);
});

test("a verdict is one of shown, missed and not-yet, and carries a reason", () => {
  assert.match(check([{ ...shown, verdict: "fine" }, waiting])[0], /verdict is "fine", not one of shown, missed, not-yet/u);
  assert.deepEqual(check([{ ...shown, reason: " " }, waiting]), ["#121 has no reason"]);
});

test("a command that timed out or printed nothing can only be not-yet", () => {
  const timedOut = { exit: null, timedOut: true, error: "" };
  const problems = check([shown, waiting], { ran: new Map([[121, timedOut], [130, good]]) });
  assert.match(problems[0], /#121's command printed no output that can show a result \(it timed out\)/u);
  const empty = check([shown, waiting], { outputs: new Map([[121, "  \n"], [130, OUTPUT]]) });
  assert.match(empty[0], /\(empty output\)/u);
  assert.deepEqual(check([{ issue: 121, verdict: "not-yet", reason: "it timed out" }, waiting], { ran: new Map([[121, timedOut], [130, good]]) }), []);
});

test("a command that exits non-zero still printed what a verdict can rest on", () => {
  assert.equal(printed({ exit: 1, timedOut: false, error: "" }, "pick timeouts: 2"), true);
  assert.equal(printed({ exit: null, timedOut: false, error: "spawn bash ENOENT" }, ""), false);
});
