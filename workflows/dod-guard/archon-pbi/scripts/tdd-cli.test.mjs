// The spec build's whole check (checkCommand in tdd-cli.mjs): what it records
// when every command ends within its limit, however long they take in all, and
// when one runs out of time or fails. The tests of exec's own limit are in
// tdd-gates.test.mjs.
//
// Every test hands checkCommand a runner that answers at once for each named
// command, so none of them spawns a gate, waits on a clock, or depends on how
// long node takes to start on a busy machine. The git calls of the check
// itself are real, which is why each test starts from a copy of one checkout.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { examplesFrom } from "./spec.mjs";
import { checkCommand, nextCommand } from "./tdd-cli.mjs";
import { ranOutOfTime } from "./tdd-gates.mjs";
import { GATE_LIMIT_MS, newState, nextTurn, PROFILES, recordTurn } from "./tdd.mjs";

const FAKE = "test/fake-gates";
const BRANCH = "codex/5-boxes";
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
const MINUTE = 60 * 1000;

const body = `<!-- archon:spec kind=feature -->\n\n## Request\n\nBoxes.\n\n## Examples\n\n### E1: one box\n\n- Observe: one box shows\n\n## Acceptance criteria\n\n- [ ] E1: one box\n`;
const TEST_FILE = 'class BoxTests\n{\n    [Fact]\n    [Trait("Example", "E1")]\n    public void ShowsOneBox() {}\n}\n';

// A profile whose commands are named and never run: the runner below answers
// for each one, so the program they name does not exist.
function fakeProfile() {
  const at = (name) => ["gate", [name]];
  return {
    limit: GATE_LIMIT_MS,
    tests: ["UnitTests/", "Game/Smoke/"],
    format: at("format"),
    compile: at("compile"),
    unit: at("unit-tests"),
    unitOf: () => at("example-tests"),
    smoke: () => at("smoke"),
    gates: () => [at("build"), at("unit-tests"), at("smoke")],
  };
}

// A command runner that answers at once for each fakeProfile command and
// spawns nothing. `plan` maps a command's name to how it ends: "hang" (it
// never exits, so its limit stops it), "fail" (it exits with an error), or an
// object: { minutes } (it takes that long, and its limit stops it when the
// limit is shorter), { ok: false } and { output } (what it prints). A command
// the plan leaves out passes at once. A stopped command answers as exec does,
// with ranOutOfTime's text over `<name> started`. `ran` lists every command
// it was asked to run, in order, with its limit.
function fakeRunner(plan = {}) {
  const ran = [];
  const run = (repo, command, limit) => {
    const name = command[1][0];
    const how = plan[name] ?? {};
    ran.push([name, limit]);
    if (how === "hang" || (how.minutes ?? 0) * MINUTE > limit) {
      return { ok: false, output: `${name} started\n`, ranOut: ranOutOfTime(command, limit, `${name} started`) };
    }
    return { ok: how !== "fail" && how.ok !== false, output: how.output ?? `${name} started\n${name} finished\n`, ranOut: "" };
  };
  return { run, ran };
}

// The folder that holds a checkout on a branch and the bare origin it pushes
// to, built once for every test. Building them is a dozen git calls, which
// take seconds each on a busy machine, so each test copies the folder. The
// checkout names its origin by a path relative to itself, so a copy needs no
// call to point it at its own origin.
let template = null;
const cleanups = [];
after(() => {
  for (const clean of cleanups) {
    clean();
  }
});

function templateRoot() {
  if (!template) {
    const own = { after: (clean) => cleanups.push(clean) };
    const root = scratch(own, "tdd-template-");
    const origin = join(root, "origin");
    mkdirSync(origin);
    git(origin, ["init", "-q", "--bare"]);
    const repo = initRepo(own, "tdd-checkout-");
    writeFileSync(join(repo, "README.md"), "boxes\n");
    commitAll(repo);
    git(repo, ["switch", "-q", "-c", BRANCH]);
    git(repo, ["remote", "add", "origin", origin]);
    git(repo, ["push", "-q", "-u", "origin", BRANCH]);
    git(repo, ["remote", "set-url", "origin", "../origin"]);
    cpSync(repo, join(root, "repo"), { recursive: true });
    template = root;
  }
  return template;
}

// A checkout on a branch with a bare origin and a state folder at the turn
// of `role`, with that turn begun, as the node `next` leaves it. `base` is the
// commit the turn began from.
function turnOf(t, role, profile) {
  PROFILES[FAKE] = profile;
  t.after(() => {
    delete PROFILES[FAKE];
  });
  const root = scratch(t, "tdd-turn-");
  cpSync(templateRoot(), root, { recursive: true });
  const repo = join(root, "repo");
  const dir = scratch(t, "tdd-state-");
  mkdirSync(join(dir, "turns"));
  let state = newState({ issue: 5, repository: FAKE, branch: BRANCH, base: "main", examples: examplesFrom(body), done: new Set() });
  const verdicts = { implement: ["red"], refactor: ["red", "green"] }[role] ?? [];
  for (const outcome of verdicts) {
    state = recordTurn(state, { outcome, detail: `${outcome} detail`, sha: "aaaa1111" });
  }
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const next = JSON.parse(nextCommand({ dir, repo }));
  assert.deepEqual([next.state, next.role], ["run", role]);
  const run = { repo, origin: join(root, "origin"), dir };
  return { ...run, base: saved(run).pending.base };
}

const verdictOf = (run, said, runner) =>
  JSON.parse(checkCommand({ dir: run.dir, repo: run.repo, repository: FAKE, result: JSON.stringify(said), run: runner.run }));
const saved = (run) => JSON.parse(readFileSync(join(run.dir, "state.json"), "utf8"));
const changeCode = (run) => {
  mkdirSync(join(run.repo, "Core"), { recursive: true });
  writeFileSync(join(run.repo, "Core", "Box.cs"), "class Box {}\n");
};
const IMPLEMENTED = { outcome: "done", summary: "made the case pass" };
const REFACTORED = { outcome: "refactored", smell: "a long method", refactoring: "Extract Method", summary: "split it" };

// The check's side of E1: once every gate has passed, whatever the time they
// took in all, the check commits the turn, pushes it and records the verdict.
// The runner says the gates take 8, 14 and 3 minutes (and the formatter 1)
// without waiting, so the check runs 26 minutes of commands, past the old
// 20-minute limit, and each command is within its own limit. That the check
// node's own limit outlasts all the commands at theirs is a test in
// tdd-gates.test.mjs.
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

test("E2: an implementer's gate that hangs is stopped, and the turn is wrong with the gate, the time and its output", (t) => {
  const run = turnOf(t, "implement", fakeProfile());
  changeCode(run);
  const runner = fakeRunner({ "unit-tests": "hang" });
  const verdict = verdictOf(run, IMPLEMENTED, runner);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^gate unit-tests ran out of time after 30 minutes and was stopped\. Its last output: unit-tests started$/u);
  assert.deepEqual(runner.ran.map(([name]) => name), ["format", "build", "unit-tests"], "the gates after the hung one do not run");
  const later = saved(run);
  assert.deepEqual([later.pending, later.turn.tries.length, nextTurn(later).role], [null, 1, "implement"], "one failed try, and the implementer goes again");
  assert.match(later.turn.tries[0], /unit-tests ran out of time/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "", "the turn's change is thrown away");
});

test("E2: a refactorer's gate that hangs is stopped on the same limit, and the refactor is thrown away", (t) => {
  const run = turnOf(t, "refactor", fakeProfile());
  changeCode(run);
  const verdict = verdictOf(run, REFACTORED, fakeRunner({ build: "hang" }));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^the refactor broke a gate: gate build ran out of time after 30 minutes and was stopped\. Its last output: build started$/u);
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

// The tester's check when every command ends within its limit: the runner says
// the unit runs pass and the new smoke scene fails, so the turn is red.
test("the tester's check runs its build, both test runs and the smoke run, each with the limit, and records red", (t) => {
  const run = turnOf(t, "test", fakeProfile());
  mkdirSync(join(run.repo, "Game", "Smoke"), { recursive: true });
  writeFileSync(join(run.repo, "Game", "Smoke", "box.tscn"), "[gd_scene format=3]\n");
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
