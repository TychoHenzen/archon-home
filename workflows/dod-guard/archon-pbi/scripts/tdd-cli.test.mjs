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
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { examplesFrom } from "./spec.mjs";
import { checkCommand, nextCommand } from "./tdd-cli.mjs";
import { RanOut, ranOutOfTime } from "./tdd-gates.mjs";
import { GATE_LIMIT_MS, newState, nextTurn, PROFILES, recordTurn } from "./tdd.mjs";

const FAKE = "test/fake-gates";
const BRANCH = "codex/5-boxes";
const PACK = fileURLToPath(new URL("../../", import.meta.url));
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
const MINUTE = 60 * 1000;
// What the check node needs beyond its commands' limits for the git work
// around them: the reset, the commit and the push of a turn.
const GIT_MARGIN_MS = 15 * MINUTE;
// A saved expected-output file the build records again, and the tester's
// words of the issue that call for it.
const SAVED_FILE = "UnitTests/Snapshots/box.json";
const WORDS = "one box shows";

const body = `<!-- archon:spec kind=feature -->\n\n## Request\n\nBoxes.\n\n## Examples\n\n### E1: one box\n\n- Observe: one box shows\n\n## Acceptance criteria\n\n- [ ] E1: one box\n`;
const TEST_FILE = 'class BoxTests\n{\n    [Fact]\n    [Trait("Example", "E1")]\n    public void ShowsOneBox() {}\n}\n';

// A profile whose commands are named and never run: the runner below answers
// for each one, so the program they name does not exist. It has write-off's
// shape: a formatter and three gates, a record command and saved files.
function fakeProfile() {
  const at = (name) => ["gate", [name]];
  return {
    limit: GATE_LIMIT_MS,
    tests: ["UnitTests/", "Game/Smoke/"],
    saved: ["UnitTests/Snapshots/"],
    record: at("record"),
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
// never exits, so its limit ends it), "fail" (it exits with an error), or an
// object: { minutes } (it takes that long, and its limit ends it when the
// limit is shorter), { ok: false }, { output } (what it prints) and { writes }
// (a file it leaves in the checkout). An array is how the command ends on each
// call in turn, the last entry for every call after. A command the plan leaves
// out passes at once. An ended command throws RanOut as exec does, with
// ranOutOfTime's text over `<name> started`. `ran` lists every command it was
// asked to run, in order, with its limit.
function fakeRunner(plan = {}) {
  const ran = [];
  const calls = {};
  const endingOf = (name) => {
    const entry = plan[name] ?? {};
    calls[name] = (calls[name] ?? -1) + 1;
    return Array.isArray(entry) ? entry[Math.min(calls[name], entry.length - 1)] : entry;
  };
  const run = (repo, command, limit) => {
    const name = command[1][0];
    const ending = endingOf(name);
    ran.push([name, limit]);
    if (ending === "hang" || (ending.minutes ?? 0) * MINUTE > limit) {
      throw new RanOut(ranOutOfTime(command, limit, `${name} started`));
    }
    if (ending.writes) {
      mkdirSync(dirname(join(repo, ending.writes)), { recursive: true });
      writeFileSync(join(repo, ending.writes), "{}\n");
    }
    return { ok: ending !== "fail" && ending.ok !== false, output: ending.output ?? `${name} started\n${name} finished\n` };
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
// The tester named words of the issue that call for a saved file to change,
// so a gate's failure may be answered by recording the saved files again.
const nameWords = (run) => {
  const state = saved(run);
  state.examples[0].rerecord = WORDS;
  writeFileSync(join(run.dir, "state.json"), JSON.stringify(state));
};
// The check node's limit in pbi-tdd-example.yaml, in milliseconds.
function nodeLimit() {
  const text = readFileSync(join(PACK, "archon-pbi-tdd-example/pbi-tdd-example.yaml"), "utf8").replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === "- id: check");
  const node = lines.slice(start + 1).join("\n").split(/\n\s*- id: /u)[0];
  return Number(/\n\s+timeout: (\d+)\n/u.exec(node)?.[1]);
}
const IMPLEMENTED = { outcome: "done", summary: "made the case pass" };
const REFACTORED = { outcome: "refactored", smell: "a long method", refactoring: "Extract Method", summary: "split it" };
const names = (runner) => runner.ran.map(([name]) => name);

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

// Each of the tester's test runs after its build has the same limit: the
// whole unit run, the run of the example's own cases and the smoke run.
for (const name of ["unit-tests", "example-tests", "smoke"]) {
  test(`E2: a tester's ${name} run that hangs is stopped on the same limit, and no red test is recorded`, (t) => {
    const run = turnOf(t, "test", fakeProfile());
    mkdirSync(join(run.repo, "Game", "Smoke"), { recursive: true });
    writeFileSync(join(run.repo, "Game", "Smoke", "box.tscn"), "[gd_scene format=3]\n");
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
