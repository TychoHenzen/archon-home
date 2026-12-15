// The spec build's whole check (checkCommand in tdd-cli.mjs): what it records
// when every command ends within its limit, however long they take in all, and
// when one runs out of time or fails. The tests of exec's own limit are in
// tdd-gates.test.mjs. Every test hands checkCommand a runner that answers at
// once (testing/tdd-fixture.mjs), so none of them waits on a clock.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { GATE_LIMIT_MS, nextTurn, PROFILES } from "./tdd.mjs";
import {
  BRANCH,
  changeCode,
  fakeProfile,
  fakeRunner,
  MINUTE,
  nameWords,
  names,
  SAVED_FILE,
  saved,
  TEST_FILE,
  turnOf,
  verdictOf,
} from "./testing/tdd-fixture.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
// What the check node needs beyond its commands' limits for the git work
// around them: the reset, the commit and the push of a turn.
const GIT_MARGIN_MS = 15 * MINUTE;
const IMPLEMENTED = { outcome: "done", summary: "made the case pass" };
const REFACTORED = { outcome: "refactored", smell: "a long method", refactoring: "Extract Method", summary: "split it" };

// The check node's limit in pbi-tdd-example.yaml, in milliseconds.
function nodeLimit() {
  const text = readFileSync(join(PACK, "archon-pbi-tdd-example/pbi-tdd-example.yaml"), "utf8").replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === "- id: check");
  const node = lines.slice(start + 1).join("\n").split(/\n\s*- id: /u)[0];
  return Number(/\n\s+timeout: (\d+)\n/u.exec(node)?.[1]);
}

// The check's side of E1: once every gate has passed, whatever the time they
// took in all, the check commits the turn, pushes it and records the verdict.
// The runner says the gates take 8, 14 and 3 minutes (and the formatter 1)
// without waiting, so the check runs 26 minutes of commands, past the old
// 20-minute limit, and each command is within its own limit.
test("E1: an implementer's check whose gates take 26 minutes in all records green, commits and pushes", (t) => {
  const plan = { format: { minutes: 1 }, build: { minutes: 8 }, "unit-tests": { minutes: 14 }, smoke: { minutes: 3 } };
  const total = Object.values(plan).reduce((sum, { minutes }) => sum + minutes, 0);
  assert.ok(total * MINUTE > OLD_NODE_LIMIT_MS, `${total} minutes is past the old 20-minute limit`);
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  const runner = fakeRunner(plan);
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.deepEqual([verdict.outcome, verdict.detail], ["green", "the case passes with every gate green"]);
  assert.deepEqual(runner.ran, [["format", GATE_LIMIT_MS], ["build", GATE_LIMIT_MS], ["unit-tests", GATE_LIMIT_MS], ["smoke", GATE_LIMIT_MS]]);
  const head = git(run.repo, ["rev-parse", "HEAD"]);
  assert.notEqual(head, run.base, "the turn is committed");
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), head, "the turn's commit is pushed");
  assert.equal(nextTurn(saved(run)).role, "refactor");
});

// The most commands one check runs is an implementer's, whose gates fail on
// the last gate: the formatter and the three gates, the record command that
// writes the saved files again, then the formatter and the gates once more.
// The runner drives that through the real check, so the count is measured, not
// written down here, and each command takes nearly its whole limit.
test("E1: the check node's limit outlasts the most commands one check runs, each at its own limit", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  nameWords(run);
  const slow = { minutes: GATE_LIMIT_MS / MINUTE - 1 };
  const plan = { format: slow, build: slow, "unit-tests": slow, smoke: [{ ...slow, ok: false }, slow], record: { ...slow, writes: SAVED_FILE } };
  const runner = fakeRunner(plan);
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.deepEqual([verdict.outcome, verdict.detail], ["green", `the case passes with every gate green, with ${SAVED_FILE} recorded again from the new code`]);
  const commands = runner.ran.length;
  assert.ok(commands > fakeProfile().gates().length + 1, `${commands} commands include the record and the second pass`);
  assert.equal(fakeProfile().gates().length, PROFILES["TychoHenzen/write-off"].gates().length, "the stand-in has write-off's gates");
  const limit = nodeLimit();
  assert.ok(limit > OLD_NODE_LIMIT_MS, `the check node's limit, ${limit} ms, is not past the old 20 minutes`);
  assert.ok(
    limit >= commands * GATE_LIMIT_MS + GIT_MARGIN_MS,
    `the check node's limit, ${limit} ms, does not clear ${commands} commands of ${GATE_LIMIT_MS} ms and the git work`,
  );
});

test("E2: an implementer's gate that hangs is stopped, and the turn is wrong with the gate, the time and its output", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  const runner = fakeRunner({ "unit-tests": "hang" });
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate unit-tests ran out of time after 30 minutes and was stopped\. Its last output: unit-tests started$/u);
  assert.deepEqual(names(runner), ["format", "build", "unit-tests"], "the gates after the hung one do not run");
  const later = saved(run);
  assert.deepEqual([later.pending, later.turn.tries.length, nextTurn(later).role], [null, 1, "implement"], "one failed try, and the implementer goes again");
  assert.match(later.turn.tries[0], /unit-tests ran out of time/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "", "the turn's change is thrown away");
});

// A hung gate is not a failure the saved files could explain, so the build
// does not record them again after it, even when the tester named the issue's
// words for the change, and the turn can never end green.
test("E2: after a gate that hangs the record command never runs, and the turn is wrong", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  nameWords(run);
  const pushed = git(run.origin, ["rev-parse", BRANCH]);
  const runner = fakeRunner({ "unit-tests": "hang", record: { writes: SAVED_FILE } });
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate unit-tests ran out of time after 30 minutes/u);
  assert.deepEqual(names(runner), ["format", "build", "unit-tests"], "the record command did not run");
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), pushed, "nothing is pushed");
});

test("E2: a record command that hangs is stopped on the same limit, and the turn is wrong naming it", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  nameWords(run);
  const runner = fakeRunner({ "unit-tests": "fail", record: "hang" });
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate record ran out of time after 30 minutes and was stopped\. Its last output: record started$/u);
  assert.deepEqual(names(runner), ["format", "build", "unit-tests", "record"]);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("E2: a gate that hangs after the saved files are recorded again ends the turn as wrong, and the recorded file is thrown away", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  nameWords(run);
  const runner = fakeRunner({ smoke: ["fail", "hang"], record: { writes: SAVED_FILE } });
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate smoke ran out of time after 30 minutes and was stopped\. Its last output: smoke started$/u);
  assert.deepEqual(names(runner), ["format", "build", "unit-tests", "smoke", "record", "format", "build", "unit-tests", "smoke"]);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(run.repo, SAVED_FILE)), false, "the recorded file is gone");
});

test("E2: a refactorer's gate that hangs is stopped on the same limit, and the refactor is thrown away", (t) => {
  const run = turnOf(t, "refactor", fakeProfile());
  changeCode(run);
  const verdict = verdictOf(run, REFACTORED, fakeRunner({ build: "hang" }));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate build ran out of time after 30 minutes and was stopped\. Its last output: build started$/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("E2: a tester's build that hangs is stopped on the same limit, and the test is thrown away", (t) => {
  const run = turnOf(t, "test", fakeProfile());
  mkdirSync(join(run.repo, "UnitTests"));
  writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), TEST_FILE);
  const verdict = verdictOf(run, { outcome: "done", summary: "added a case", retired: "" }, fakeRunner({ compile: "hang" }));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate compile ran out of time after 30 minutes and was stopped\. Its last output: compile started$/u);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

const addScene = (run) => {
  mkdirSync(join(run.repo, "Game", "Smoke"), { recursive: true });
  writeFileSync(join(run.repo, "Game", "Smoke", "box.tscn"), "[gd_scene format=3]\n");
};

// Each of the tester's test runs after its build has the same limit: the
// whole unit run, the run of the example's own cases and the smoke run.
for (const name of ["unit-tests", "example-tests", "smoke"]) {
  test(`E2: a tester's ${name} run that hangs is stopped on the same limit, and no red test is recorded`, (t) => {
    const run = turnOf(t, "test", fakeProfile());
    addScene(run);
    const runner = fakeRunner({ [name]: "hang" });
    const verdict = verdictOf(run, { outcome: "done", summary: "added a scene", retired: "" }, runner);
    assert.equal(verdict.outcome, "wrong");
    assert.match(verdict.detail, new RegExp(`^gate ${name} ran out of time after 30 minutes and was stopped\\. Its last output: ${name} started$`, "u"));
    assert.equal(names(runner).at(-1), name, "the runs after the hung one do not run");
    assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base, "no red test is committed");
    assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  });
}

// The tester's check when every command ends within its limit: the runner says
// the unit runs pass and the new smoke scene fails, so the turn is red.
test("the tester's check runs its build, both test runs and the smoke run, each with the limit, and records red", (t) => {
  const run = turnOf(t, "test", fakeProfile());
  addScene(run);
  const passed = { output: "Passed!  - Failed: 0, Passed: 5, Skipped: 0, Total: 5" };
  const runner = fakeRunner({ "unit-tests": passed, "example-tests": passed, smoke: { ok: false, output: "box never printed SMOKE OK" } });
  const verdict = verdictOf(run, { outcome: "done", summary: "added a scene", retired: "" }, runner);
  assert.equal(verdict.outcome, "red");
  assert.deepEqual(
    runner.ran,
    ["compile", "unit-tests", "example-tests", "smoke"].map((name) => [name, GATE_LIMIT_MS]),
  );
  assert.notEqual(git(run.repo, ["rev-parse", "HEAD"]), run.base, "the red test is committed");
});

test("Keeps: a gate that fails is still judged wrong with its output, and the implementer tries again", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  const verdict = verdictOf(run, IMPLEMENTED, fakeRunner({ "unit-tests": "fail" }));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate unit-tests failed: unit-tests started\s+unit-tests finished$/u);
  assert.doesNotMatch(verdict.detail, /ran out of time/u);
  const later = saved(run);
  assert.deepEqual([later.turn.tries.length, nextTurn(later).role], [1, "implement"]);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
});
