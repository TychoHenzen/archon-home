// The spec build's check gives every command a time limit of its own, so a
// check whose gates take longer than the old 20 minutes in all still ends in
// a verdict, and a gate that hangs ends as a failed try with its output.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { examplesFrom } from "./spec.mjs";
import { checkCommand, nextCommand } from "./tdd-cli.mjs";
import { exec, gatesFail, spanOf } from "./tdd-gates.mjs";
import { GATE_LIMIT_MS, newState, nextTurn, PROFILES, recordTurn } from "./tdd.mjs";

const WRITE_OFF = PROFILES["TychoHenzen/write-off"];
const FAKE = "test/slow-gates";
const BRANCH = "codex/5-boxes";
const GATE = fileURLToPath(new URL("./testing/slow-gate.mjs", import.meta.url));
const PACK = fileURLToPath(new URL("../../", import.meta.url));
const OLD_NODE_LIMIT_MS = 20 * 60 * 1000;
const MINUTE = 60 * 1000;
// The limit of the tests that stop a hang: long enough that a gate which
// should pass starts and finishes inside it on a machine too busy to start
// node in under a few seconds, while the hung gate waits a minute.
const SHORT = 12_000;

// ---------------------------------------------------------------- the limits

// What each of write-off's commands takes on a busy machine, in minutes
// (the issue's example: 8, 14 and 3 for the three gates). The fake `run`
// stops a command that takes longer than the limit it is given, as exec does.
const TAKES = new Map([
  ["format", 1],
  ["build", 8],
  ["test", 14],
  ["node", 3],
]);
const taking = (repo, [program, args], limit) => {
  const minutes = TAKES.get(program === "dotnet" ? args[0] : program);
  return minutes * MINUTE > limit ? { ok: false, output: "", ranOut: "stopped" } : { ok: true, output: "", ranOut: "" };
};

test("E1: gates that take 25 minutes in all, each within its own limit, all pass", () => {
  const gates = [WRITE_OFF.format, ...WRITE_OFF.gates()];
  const total = gates.reduce((sum, [program, args]) => sum + TAKES.get(program === "dotnet" ? args[0] : program), 0);
  assert.ok(total * MINUTE > OLD_NODE_LIMIT_MS, `${total} minutes is past the old 20-minute limit`);
  assert.equal(gatesFail("unused", WRITE_OFF, taking), "");
});

test("E1: the check's node outlasts every command it can run, and the old 20 minutes", () => {
  const text = readFileSync(join(PACK, "archon-pbi-tdd-example/pbi-tdd-example.yaml"), "utf8").replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === "- id: check");
  const node = lines.slice(start + 1).join("\n").split(/\n\s*- id: /u)[0];
  const limit = Number(/\n\s+timeout: (\d+)\n/u.exec(node)?.[1]);
  // The most commands one check runs: the formatter and the gates for the
  // implementer and the refactorer, and the build, the two test runs and the
  // smoke run for the tester.
  const commands = Math.max(1 + WRITE_OFF.gates().length, 4);
  assert.ok(limit > OLD_NODE_LIMIT_MS, `the check node's limit, ${limit} ms, is not past the old 20 minutes`);
  assert.ok(limit > commands * WRITE_OFF.limit, `the check node's limit, ${limit} ms, does not clear ${commands} commands of ${WRITE_OFF.limit} ms`);
  assert.equal(WRITE_OFF.limit, GATE_LIMIT_MS);
});

test("Keeps: the check runs the formatter and the same gates CI requires, in order, each with the limit", (t) => {
  const godot = process.env.GODOT;
  process.env.GODOT = "godot-console";
  t.after(() => {
    if (godot === undefined) {
      delete process.env.GODOT;
    } else {
      process.env.GODOT = godot;
    }
  });
  const ran = [];
  const recording = (repo, command, limit) => {
    ran.push([command, limit]);
    return { ok: true, output: "", ranOut: "" };
  };
  assert.equal(gatesFail("unused", WRITE_OFF, recording), "");
  assert.deepEqual(ran, [
    [["dotnet", ["format", "WriteOff.sln", "--exclude", "addons/"]], GATE_LIMIT_MS],
    [["dotnet", ["build", "WriteOff.sln", "-c", "Release", "-warnaserror", "-nologo", "-v:q"]], GATE_LIMIT_MS],
    [["dotnet", ["test", "UnitTests/WriteOff.UnitTests.csproj", "-c", "Release", "-nologo", "-p:CollectCoverage=true"]], GATE_LIMIT_MS],
    [["node", ["tools/godot-smoke/smoke.mjs", "--godot=godot-console", "--copy-sidecars"]], GATE_LIMIT_MS],
  ]);
});

test("a limit reads as minutes, or as seconds under a minute", () => {
  assert.deepEqual([GATE_LIMIT_MS, 60_000, 2000, 1000].map(spanOf), ["30 minutes", "1 minute", "2 seconds", "1 second"]);
});

test("exec stops a command at its limit and keeps what it printed, and refuses to run with no limit", (t) => {
  const repo = scratch(t, "tdd-exec-");
  const hang = ["node", [GATE, "unit-tests", "60000"]];
  const stopped = exec(repo, hang, SHORT);
  assert.equal(stopped.ok, false);
  assert.match(stopped.ranOut, /^node \S+slow-gate\.mjs unit-tests ran out of time after 12 seconds and was stopped\. Its last output: unit-tests started$/u);
  const quick = exec(repo, ["node", [GATE, "unit-tests", "0"]], 20_000);
  assert.deepEqual([quick.ok, quick.ranOut, quick.output.trim()], [true, "", "unit-tests started\nunit-tests finished"]);
  assert.throws(() => exec(repo, hang, undefined), /needs a time limit above 0/u);
});

// ------------------------------------------------------ the whole check

const body = `<!-- archon:spec kind=feature -->\n\n## Request\n\nBoxes.\n\n## Examples\n\n### E1: one box\n\n- Observe: one box shows\n\n## Acceptance criteria\n\n- [ ] E1: one box\n`;
const TEST_FILE = 'class BoxTests\n{\n    [Fact]\n    [Trait("Example", "E1")]\n    public void ShowsOneBox() {}\n}\n';

// A profile whose commands are slow-gate runs. `plan` gives a command's wait
// in milliseconds and its exit code; the rest finish at once and pass.
function fakeProfile(limit, plan = {}) {
  const at = (name) => ["node", [GATE, name, ...(plan[name] ?? [0, 0]).map(String)]];
  return {
    limit,
    tests: ["UnitTests/", "Game/Smoke/"],
    format: at("format"),
    compile: at("compile"),
    unit: at("unit-tests"),
    unitOf: () => at("example-tests"),
    smoke: () => at("smoke"),
    gates: () => [at("build"), at("unit-tests"), at("smoke")],
  };
}

// A checkout on a branch with a bare origin and a state folder at the turn
// of `role`, with that turn begun, as the node `next` leaves it.
function turnOf(t, role, profile) {
  PROFILES[FAKE] = profile;
  t.after(() => {
    delete PROFILES[FAKE];
  });
  const origin = scratch(t, "tdd-origin-");
  git(origin, ["init", "-q", "--bare"]);
  const repo = initRepo(t, "tdd-gates-");
  writeFileSync(join(repo, "README.md"), "boxes\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", BRANCH]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "-u", "origin", BRANCH]);
  const dir = scratch(t, "tdd-state-");
  mkdirSync(join(dir, "turns"));
  let state = newState({ issue: 5, repository: FAKE, branch: BRANCH, base: "main", examples: examplesFrom(body), done: new Set() });
  const verdicts = { implement: ["red"], refactor: ["red", "green"] }[role] ?? [];
  for (const outcome of verdicts) {
    state = recordTurn(state, { outcome, detail: `${outcome} detail`, sha: "aaaa1111" });
  }
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const next = nextCommand({ dir, repo });
  assert.deepEqual([JSON.parse(next).state, JSON.parse(next).role], ["run", role]);
  return { repo, origin, dir, base: git(repo, ["rev-parse", "HEAD"]) };
}

const verdictOf = (run, said) => JSON.parse(checkCommand({ dir: run.dir, repo: run.repo, repository: FAKE, result: JSON.stringify(said) }));
const saved = (run) => JSON.parse(readFileSync(join(run.dir, "state.json"), "utf8"));
const changeCode = (run) => {
  mkdirSync(join(run.repo, "Core"), { recursive: true });
  writeFileSync(join(run.repo, "Core", "Box.cs"), "class Box {}\n");
};
const IMPLEMENTED = { outcome: "done", summary: "made the case pass" };
const REFACTORED = { outcome: "refactored", smell: "a long method", refactoring: "Extract Method", summary: "split it" };

// The check's side of E1: once every gate has passed, whatever the time they
// took in all, the check commits the turn, pushes it and records the verdict.
// No test can wait 25 minutes, so the first two tests cover the length: that
// gates of 8, 14 and 3 minutes each fit their limit, and that the check node's
// own limit outlasts all the commands at theirs.
test("E1: an implementer's check with every gate passing records green, commits and pushes", (t) => {
  const run = turnOf(t, "implement", fakeProfile(60_000));
  changeCode(run);
  const verdict = verdictOf(run, IMPLEMENTED);
  assert.deepEqual([verdict.outcome, verdict.detail], ["green", "the case passes with every gate green"]);
  assert.notEqual(git(run.repo, ["rev-parse", "HEAD"]), run.base, "the turn is committed");
  assert.equal(git(run.origin, ["rev-parse", BRANCH]), git(run.repo, ["rev-parse", "HEAD"]), "the turn's commit is pushed");
  assert.equal(nextTurn(saved(run)).role, "refactor");
});

test("E2: an implementer's gate that hangs is stopped, and the turn is wrong with the gate, the time and its output", (t) => {
  const run = turnOf(t, "implement", fakeProfile(SHORT, { "unit-tests": [60000, 0] }));
  changeCode(run);
  const verdict = verdictOf(run, IMPLEMENTED);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^node \S+slow-gate\.mjs unit-tests ran out of time after 12 seconds and was stopped\. Its last output: unit-tests started$/u);
  const after = saved(run);
  assert.deepEqual([after.pending, after.turn.tries.length, nextTurn(after).role], [null, 1, "implement"], "one failed try, and the implementer goes again");
  assert.match(after.turn.tries[0], /unit-tests ran out of time/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "", "the turn's change is thrown away");
});

test("E2: a refactorer's gate that hangs is stopped on the same limit, and the refactor is thrown away", (t) => {
  const run = turnOf(t, "refactor", fakeProfile(SHORT, { build: [60000, 0] }));
  changeCode(run);
  const verdict = verdictOf(run, REFACTORED);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^the refactor broke a gate: node \S+slow-gate\.mjs build ran out of time after 12 seconds and was stopped\. Its last output: build started$/u);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("E2: a tester's build that hangs is stopped on the same limit, and the test is thrown away", (t) => {
  const run = turnOf(t, "test", fakeProfile(SHORT, { compile: [60000, 0] }));
  mkdirSync(join(run.repo, "UnitTests"));
  writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), TEST_FILE);
  const verdict = verdictOf(run, { outcome: "done", summary: "added a case", retired: "" });
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^node \S+slow-gate\.mjs compile ran out of time after 12 seconds and was stopped\. Its last output: compile started$/u);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("Keeps: a gate that fails is still judged wrong with its output, and the implementer tries again", (t) => {
  const run = turnOf(t, "implement", fakeProfile(20_000, { "unit-tests": [0, 1] }));
  changeCode(run);
  const verdict = verdictOf(run, IMPLEMENTED);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^node \S+slow-gate\.mjs unit-tests failed: unit-tests started\s+unit-tests finished$/u);
  assert.doesNotMatch(verdict.detail, /ran out of time/u);
  const after = saved(run);
  assert.deepEqual([after.turn.tries.length, nextTurn(after).role], [1, "implement"]);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), run.base);
});
