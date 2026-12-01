import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import {
  abandoned,
  begin,
  branchName,
  doneIds,
  examplesFrom,
  insideTests,
  lineCounts,
  newState,
  nextExample,
  outsideTests,
  recordTurn,
  redVerdict,
  refactorVerdict,
  testCounts,
} from "./tdd.mjs";

const body = (examples) => `<!-- archon:spec kind=feature -->\n\n## Request\n\nBoxes.\n\n## Examples\n\n${examples}\n\n## Acceptance criteria\n\n- [ ] E1: one box\n`;
const TWO = "### E1: one box\n\n- Observe: one box shows\n\n### E2: two boxes\n\n- Observe: two boxes show";
const state = () => newState({ issue: 5, branch: "codex/5-boxes", examples: examplesFrom(body(TWO)), done: new Set() });
const turn = (current, outcome, extra = {}) => {
  const next = nextExample(current);
  return recordTurn(current, { id: next.id, phase: next.phase, model: next.model, outcome, detail: `${outcome} detail`, ...extra });
};

test("examplesFrom reads each example's id, name and text, and refuses a repeated id", () => {
  const examples = examplesFrom(body(TWO));
  assert.deepEqual(
    examples.map(({ id, name }) => [id, name]),
    [
      ["E1", "one box"],
      ["E2", "two boxes"],
    ],
  );
  assert.match(examples[0].text, /^### E1: one box\n\n- Observe: one box shows$/u);
  assert.throws(() => examplesFrom(body("### E1: a\n\n### E1: b")), /names an example twice/u);
});

test("a spec with no example cannot start a build", () => {
  assert.throws(
    () => newState({ issue: 5, branch: "b", examples: examplesFrom(body("No headings here.")), done: new Set() }),
    /#5's spec has no "### E<n>: <name>" example/u,
  );
});

test("a run resumes at the first example without an Example trailer", () => {
  const done = doneIds("E1\n\n  \nnot-an-id\r\n");
  assert.deepEqual([...done], ["E1"]);
  const resumed = newState({ issue: 5, branch: "b", examples: examplesFrom(body(TWO)), done });
  assert.equal(nextExample(resumed).id, "E2");
});

test("each turn gets two tries, the second on the larger model told why the first failed", () => {
  const first = nextExample(state());
  assert.deepEqual([first.state, first.phase, first.id, first.model, first.failures], ["run", "test", "E1", "medium", ""]);
  const once = turn(state(), "wrong");
  const second = nextExample(once);
  assert.deepEqual([second.phase, second.model], ["test", "large"]);
  assert.equal(second.failures, "try 1 on medium: wrong detail");
  const stopped = nextExample(turn(once, "wrong"));
  assert.equal(stopped.state, "blocked");
  assert.match(stopped.blocked, /^Both tries to write a test that fails before the change for E1 \(one box\) of #5 failed\./u);
  assert.match(stopped.blocked, /sonnet: wrong detail; opus: wrong detail$/u);
});

test("a red test hands the example to the implementer, and green moves on to the next example", () => {
  const red = turn(state(), "red", { test: "abc123" });
  const implement = nextExample(red);
  assert.deepEqual([implement.phase, implement.id, implement.model, implement.test], ["implement", "E1", "medium", "abc123"]);
  const failedOnce = turn(red, "wrong");
  assert.equal(nextExample(failedOnce).model, "large", "the implementer's tries are counted apart from the test writer's");
  const green = turn(failedOnce, "green");
  assert.deepEqual([nextExample(green).id, nextExample(green).phase, nextExample(green).model], ["E2", "test", "medium"]);
  assert.equal(nextExample(turn(turn(green, "red", { test: "def" }), "green")).state, "done");
});

test("a session that says the example cannot be done blocks it at once", () => {
  const stopped = nextExample(turn(state(), "blocked"));
  assert.equal(stopped.state, "blocked");
  assert.equal(stopped.blocked, "The test writer for E1 (one box) of #5 stopped: blocked detail");
});

test("a turn that ended before its verdict counts as a failed try", () => {
  const started = begin(state(), { ...nextExample(state()), base: "abc" });
  assert.deepEqual(started.pending, { id: "E1", phase: "test", model: "medium", base: "abc" });
  const after = abandoned(started);
  assert.equal(after.pending, null);
  assert.equal(nextExample(after).model, "large");
  assert.match(nextExample(after).failures, /the turn ended before its check recorded a verdict/u);
  assert.equal(abandoned(after), after, "a state with no pending turn is unchanged");
});

const built = (output = "") => ({ ok: output === "", output });

test("redVerdict takes a test that fails, or names code that does not exist yet", () => {
  const missing = built("A.cs(3,5): error CS0246: The type or namespace name 'Box' could not be found");
  assert.equal(redVerdict({ build: missing, unit: null, smoke: null }).outcome, "red");
  assert.equal(redVerdict({ build: built(), unit: { failed: 2, total: 2 }, smoke: null }).outcome, "red");
  const smoke = { checks: ["BoxShows"], failing: ["BoxShows"] };
  assert.equal(redVerdict({ build: built(), unit: null, smoke }).detail, "1 test(s) fail before the change");
});

test("redVerdict refuses a broken test, a filter that ran nothing, and a test that already passes", () => {
  const syntax = built("A.cs(3,5): error CS1002: ; expected\nA.cs(4,1): error CS0246: missing");
  assert.match(redVerdict({ build: syntax, unit: null, smoke: null }).detail, /for a reason other than a missing name/u);
  assert.match(redVerdict({ build: built(), unit: { failed: 0, total: 0 }, smoke: null }).detail, /ran nothing/u);
  const passing = redVerdict({ build: built(), unit: { failed: 1, total: 2 }, smoke: { checks: ["S"], failing: [] } });
  assert.equal(passing.outcome, "wrong");
  assert.match(passing.detail, /^2 of the example's 3 tests pass before any change/u);
});

test("testCounts reads dotnet test's summary and counts nothing without one", () => {
  assert.deepEqual(testCounts("Failed!  - Failed:     2, Passed:     1, Skipped:     0, Total:     3"), { failed: 2, total: 3 });
  assert.deepEqual(testCounts("No test matches the given testcase filter"), { failed: 0, total: 0 });
});

const ROOTS = ["UnitTests/", "Game/Smoke/"];

test("the test writer stays in the test folders and the implementer out of them, Godot sidecars aside", () => {
  const changed = ["UnitTests/BoxTests.cs", "Game/Smoke/Box.tscn", "Game/Smoke/Box.cs.uid", "Core/Box.cs"];
  assert.deepEqual(outsideTests(changed, ROOTS), ["Core/Box.cs"]);
  assert.deepEqual(insideTests(changed, ROOTS), ["UnitTests/BoxTests.cs", "Game/Smoke/Box.tscn"]);
});

test("a refactor stands only when the code outside the tests gets no larger", () => {
  const numstat = "4\t10\tCore/Box.cs\n9\t0\tUnitTests/BoxTests.cs\n1\t0\tGame/Box.cs.uid\n-\t-\tart/box.png\n";
  assert.deepEqual(lineCounts(numstat, ROOTS), { added: 4, removed: 10 });
  assert.deepEqual(refactorVerdict({ added: 4, removed: 10 }), { keep: true, detail: "the refactor removed 6 lines net" });
  assert.equal(refactorVerdict({ added: 5, removed: 5 }).keep, true);
  assert.equal(refactorVerdict({ added: 6, removed: 5 }).keep, false);
});

test("branchName follows next-ticket's codex/<n>-<slug> under 64 characters", () => {
  assert.equal(branchName(24, "Show the total, at once!"), "codex/24-show-the-total-at-once");
  const long = branchName(24, "word ".repeat(30));
  assert.ok(long.length < 64 && !long.endsWith("-"), long);
  assert.equal(branchName(24, "!!!"), "codex/24-spec");
});

const CLI = fileURLToPath(new URL("./tdd-cli.mjs", import.meta.url));
const cli = (args, cwd) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

// The step reads status and finish on every spec build, so both report a
// build that never started instead of failing the step.
test("status and finish report a build whose start was blocked", (t) => {
  const cwd = scratch(t, "tdd-cli-");
  const dir = join(cwd, "missing");
  const status = cli(["status", `--dir=${dir}`, `--repo=${cwd}`], cwd);
  assert.equal(status.state, "blocked");
  assert.match(status.blocked, /never started/u);
  const finish = cli(["finish", `--dir=${dir}`, `--repo=${cwd}`, "--repository=TychoHenzen/write-off"], cwd);
  assert.deepEqual([finish.outcome, finish.refactor], ["blocked", "none"]);
});

test("left keeps the example loop going only while a turn is left to run", (t) => {
  const cwd = scratch(t, "tdd-cli-");
  const left = (current) => {
    writeFileSync(join(cwd, "state.json"), JSON.stringify(current));
    return spawnSync(process.execPath, [CLI, "left", `--dir=${cwd}`], { cwd, encoding: "utf8" }).status;
  };
  assert.equal(left(state()), 1);
  assert.equal(left(turn(turn(state(), "wrong"), "wrong")), 0, "a blocked example ends the loop");
});

// A session's prompt forbids commits. One it makes anyway is judged as a
// change in the tree and thrown away with the rest of the turn.
test("check judges a commit the session made and throws the turn away to where it started", (t) => {
  const repo = initRepo(t, "tdd-check-");
  writeFileSync(join(repo, "README.md"), "boxes\n");
  commitAll(repo);
  const dir = scratch(t, "tdd-state-");
  writeFileSync(join(dir, "state.json"), JSON.stringify(state()));
  const next = cli(["next", `--dir=${dir}`, `--repo=${repo}`], repo);
  assert.deepEqual([next.state, next.phase, next.id], ["run", "test", "E1"]);
  const base = git(repo, ["rev-parse", "HEAD"]);
  mkdirSync(join(repo, "Core"));
  writeFileSync(join(repo, "Core", "Box.cs"), "class Box {}\n");
  commitAll(repo, "the session's own commit");
  const said = JSON.stringify({ outcome: "done", summary: "wrote it" });
  const verdict = cli(["check", `--dir=${dir}`, `--repo=${repo}`, "--repository=TychoHenzen/write-off", `--result=${said}`], repo);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /changed paths outside the test folders: Core\/Box\.cs/u);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), base);
  assert.equal(existsSync(join(repo, "Core", "Box.cs")), false);
  const after = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  assert.equal(after.pending, null);
  assert.equal(nextExample(after).model, "large");
});
