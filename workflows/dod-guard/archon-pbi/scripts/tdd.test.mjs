import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { branchName } from "./build-start.mjs";
import {
  abandoned,
  begin,
  briefFor,
  cycleCounts,
  doneIds,
  examplesFrom,
  MAX_CYCLES,
  newState,
  nextTurn,
  recordTurn,
} from "./tdd.mjs";

const body = (examples) => `<!-- archon:spec kind=feature -->\n\n## Request\n\nBoxes.\n\n## Examples\n\n${examples}\n\n## Acceptance criteria\n\n- [ ] E1: one box\n`;
const TWO = "### E1: one box\n\n- Observe: one box shows\n\n### E2: two boxes\n\n- Observe: two boxes show";
const BRANCH = "codex/5-boxes";
const state = (cycles = {}) =>
  newState({ issue: 5, repository: "o/r", branch: BRANCH, base: "main", examples: examplesFrom(body(TWO)), done: new Set(), cycles });
const turn = (current, outcome, sha = "") => recordTurn(current, { outcome, detail: `${outcome} detail`, sha });
const roleOf = (current) => nextTurn(current).role;
// One full cycle: a red test, its green change, and a refactor.
const cycle = (current, refactor = "unchanged") => turn(turn(turn(current, "red", "aaa"), "green", "bbb"), refactor, "ccc");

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
    () => newState({ issue: 5, repository: "o/r", branch: "b", base: "main", examples: examplesFrom(body("No headings here.")), done: new Set() }),
    /#5's spec has no "### E<n>: <name>" example/u,
  );
});

test("a run resumes at the first example without an Example trailer, with its passing cases counted", () => {
  const done = doneIds("E1\n\n  \nnot-an-id\r\n");
  assert.deepEqual([...done], ["E1"]);
  const cycles = cycleCounts("E1\nE2\nE2\n\n");
  assert.deepEqual(cycles, { E1: 1, E2: 2 });
  const resumed = newState({ issue: 5, repository: "o/r", branch: "b", base: "main", examples: examplesFrom(body(TWO)), done, cycles });
  assert.deepEqual(nextTurn(resumed), { state: "run", role: "test", id: "E2", name: "two boxes" });
  assert.equal(resumed.examples[1].cycles, 2);
});

test("the roles take turns: red goes to the implementer, green to the refactorer, then the tester again", () => {
  const red = turn(state(), "red", "aaa");
  assert.equal(roleOf(red), "implement");
  assert.deepEqual(red.red, { sha: "aaa", detail: "red detail" });
  const green = turn(red, "green", "bbb");
  assert.deepEqual([roleOf(green), green.red, green.examples[0].cycles], ["refactor", null, 1]);
  const kept = turn(green, "kept", "ccc");
  assert.deepEqual([roleOf(kept), nextTurn(kept).id], ["test", "E1"]);
  assert.deepEqual([roleOf(turn(green, "unchanged")), nextTurn(turn(green, "unchanged")).id], ["test", "E1"]);
});

test("covered closes the example and moves the tester to the next one, until none is left", () => {
  const first = turn(cycle(state()), "covered", "ddd");
  assert.deepEqual([first.examples[0].done, nextTurn(first).id, roleOf(first)], [true, "E2", "test"]);
  assert.deepEqual(nextTurn(turn(cycle(first), "covered")), { state: "done" });
});

test("the tester and the implementer get three tries each, told why, then the example blocks", () => {
  const once = turn(state(), "wrong");
  assert.deepEqual([roleOf(once), once.turn.tries], ["test", ["wrong detail"]]);
  const stopped = nextTurn(turn(turn(once, "wrong"), "wrong"));
  assert.equal(stopped.state, "blocked");
  assert.match(stopped.blocked, /^The tester for E1 \(one box\) of #5 failed 3 tries in a row\. The last: wrong detail$/u);
  const red = turn(state(), "red", "aaa");
  const implementer = turn(turn(red, "wrong"), "wrong");
  assert.deepEqual([roleOf(implementer), implementer.turn.tries.length], ["implement", 2]);
  assert.match(nextTurn(turn(implementer, "wrong")).blocked, /^The implementer for E1/u);
});

test("a test handed back returns to the tester and counts against the tester's tries of that cycle", () => {
  const failedOnce = turn(state(), "wrong");
  const red = turn(failedOnce, "red", "aaa");
  assert.deepEqual(red.turn.tries, [], "the implementer's own tries start empty");
  const back = turn(red, "handback");
  assert.deepEqual([roleOf(back), back.red], ["test", null]);
  assert.deepEqual(back.turn.tries, ["wrong detail", "the implementer handed your test back: handback detail"]);
  const stopped = nextTurn(turn(turn(back, "red", "eee"), "handback"));
  assert.equal(stopped.state, "blocked");
  assert.match(stopped.blocked, /The last: the implementer handed your test back: handback detail$/u);
});

test("a refactor that fails twice is skipped, and the tester takes the next cycle", () => {
  const green = turn(turn(state(), "red", "aaa"), "green", "bbb");
  const once = turn(green, "wrong");
  assert.deepEqual([roleOf(once), once.turn.tries], ["refactor", ["wrong detail"]]);
  const skipped = turn(once, "wrong");
  assert.deepEqual([roleOf(skipped), skipped.turn.tries, nextTurn(skipped).state], ["test", [], "run"]);
});

test("a session that says the example cannot be done blocks it at once", () => {
  const stopped = nextTurn(turn(state(), "blocked"));
  assert.equal(stopped.state, "blocked");
  assert.equal(stopped.blocked, "The tester for E1 (one box) of #5 stopped: blocked detail");
});

test("an example that takes more than MAX_CYCLES cases blocks after its last refactor", () => {
  const almost = state({ E1: MAX_CYCLES - 1 });
  const blocked = nextTurn(cycle(almost));
  assert.equal(blocked.state, "blocked");
  assert.match(blocked.blocked, new RegExp(`took ${MAX_CYCLES} test cases without the tester declaring it covered`, "u"));
});

test("a turn cannot end in another role's outcome", () => {
  assert.throws(() => turn(state(), "green"), /the tester's turn cannot end "green"/u);
  assert.throws(() => turn(turn(state(), "red"), "covered"), /the implementer's turn cannot end "covered"/u);
});

test("a turn that ended before its verdict counts as a failed try", () => {
  const started = begin(state(), { base: "abc" });
  assert.deepEqual(started.pending, { role: "test", id: "E1", base: "abc" });
  const after = abandoned(started);
  assert.equal(after.pending, null);
  assert.match(after.turn.tries[0], /the turn ended before its check recorded a verdict/u);
  assert.equal(abandoned(after), after, "a state with no pending turn is unchanged");
});

test("the brief says what the other roles did since this role's last turn, and why a try was thrown away", () => {
  const first = briefFor(state(), { file: "E1.md", head: "0123456789" });
  assert.match(first, /^# Your turn as the tester\n/u);
  assert.match(first, /The example is E1 \(one box\); its text is in `E1\.md`\. 0 of its test cases pass so far\./u);
  assert.match(first, /Nothing yet: this is the build's first turn\./u);
  assert.match(first, /Add the one test case that starts E1: its simplest case, failing\./u);
  const afterCycle = cycle(state(), "kept");
  const tester = briefFor(afterCycle, { file: "E1.md", head: "ccc" });
  assert.match(tester, /- The implementer made the failing test pass on E1 in commit bbb: green detail/u);
  assert.match(tester, /- The refactorer refactored on E1 in commit ccc: kept detail/u);
  assert.doesNotMatch(tester, /added a failing test/u, "the tester's own turn is not news to it");
  assert.match(tester, /or declare E1 covered when its 1 passing case\(s\) already pin everything/u);
  const implementer = briefFor(turn(afterCycle, "red", "f00ba12345"), { file: "E1.md", head: "f00ba12345" });
  assert.match(implementer, /The test is in commit f00ba123 \(`git show f00ba12345`\)\. The check saw: red detail/u);
  const refactorer = briefFor(turn(turn(afterCycle, "red", "f00"), "green", "b4r"), { file: "E1.md", head: "b4r" });
  assert.match(refactorer, /git diff origin\/main\.\.\.HEAD/u);
  const retry = briefFor(turn(state(), "wrong"), { file: "E1.md", head: "abcdef1234" });
  assert.match(retry, /reset the checkout to abcdef12, because wrong detail\n\nThis is try 2 of 3\./u);
  assert.match(retry, /Nothing: the turn below is yours again\./u);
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
  const finish = cli(["finish", `--dir=${dir}`, `--repo=${cwd}`], cwd);
  assert.deepEqual([finish.outcome, finish.blocked], ["blocked", "The spec build never started."]);
});

test("left keeps the example loop going only while a turn is left to run", (t) => {
  const cwd = scratch(t, "tdd-cli-");
  const left = (current) => {
    writeFileSync(join(cwd, "state.json"), JSON.stringify(current));
    return spawnSync(process.execPath, [CLI, "left", `--dir=${cwd}`], { cwd, encoding: "utf8" }).status;
  };
  assert.equal(left(state()), 1);
  assert.equal(left(turn(state(), "blocked")), 0, "a blocked example ends the loop");
});

// A checkout whose branch is on a bare origin, and a state folder, at the
// turn `current` describes.
function build(t, current) {
  const origin = scratch(t, "tdd-origin-");
  git(origin, ["init", "-q", "--bare"]);
  const repo = initRepo(t, "tdd-check-");
  writeFileSync(join(repo, "README.md"), "boxes\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", BRANCH]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "-u", "origin", BRANCH]);
  const dir = scratch(t, "tdd-state-");
  mkdirSync(join(dir, "turns"));
  writeFileSync(join(dir, "state.json"), JSON.stringify(current));
  return { repo, dir };
}

const said = (outcome, extra = {}) => `--result=${JSON.stringify({ outcome, summary: `${outcome} said`, ...extra })}`;
const check = ({ repo, dir }, result) => cli(["check", `--dir=${dir}`, `--repo=${repo}`, "--repository=TychoHenzen/write-off", result], repo);
const saved = (dir) => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));

// A session's rules forbid commits. One it makes anyway is judged as a
// change in the tree and thrown away with the rest of the turn.
test("check judges a commit the session made and throws the turn away to where it started", (t) => {
  const run = build(t, state());
  const next = cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  assert.deepEqual([next.state, next.role, next.id], ["run", "test", "E1"]);
  assert.match(readFileSync(next.brief, "utf8"), /^# Your turn as the tester/u);
  const base = git(run.repo, ["rev-parse", "HEAD"]);
  mkdirSync(join(run.repo, "Core"));
  writeFileSync(join(run.repo, "Core", "Box.cs"), "class Box {}\n");
  commitAll(run.repo, "the session's own commit");
  const verdict = check(run, said("done"));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /changed paths outside the test folders: Core\/Box\.cs/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), base);
  assert.equal(existsSync(join(run.repo, "Core", "Box.cs")), false);
  const after = saved(run.dir);
  assert.deepEqual([after.pending, after.turn.tries.length], [null, 1]);
});

test("a test handed back is thrown away with its red commit, and the tester writes another", (t) => {
  const run = build(t, state());
  const pushedHead = git(run.repo, ["rev-parse", "HEAD"]);
  mkdirSync(join(run.repo, "UnitTests"));
  writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), "// a red test\n");
  commitAll(run.repo, "Test E1: one box (#5)");
  writeFileSync(join(run.dir, "state.json"), JSON.stringify(turn(state(), "red", git(run.repo, ["rev-parse", "HEAD"]))));
  assert.equal(cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo).role, "implement");
  const verdict = check(run, said("handback"));
  assert.deepEqual([verdict.role, verdict.outcome, verdict.detail], ["implement", "handback", "handback said"]);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), pushedHead, "the red commit is gone");
  assert.deepEqual([roleOf(saved(run.dir)), saved(run.dir).turn.tries.length], ["test", 1]);
});

test("covered pushes an empty commit whose trailer closes the example", (t) => {
  const run = build(t, cycle(state()));
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const verdict = check(run, said("covered"));
  assert.equal(verdict.outcome, "covered", verdict.detail);
  const trailer = git(run.repo, ["log", "-1", "--format=%(trailers:key=Example,valueonly)", `origin/${BRANCH}`]);
  assert.equal(trailer.trim(), "E1");
  assert.deepEqual([saved(run.dir).examples[0].done, nextTurn(saved(run.dir)).id], [true, "E2"]);
});

test("covered is refused for an example with no passing case", (t) => {
  const run = build(t, state());
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const verdict = check(run, said("covered"));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /no test case of E1 passes yet/u);
});

test("a refactorer that changed nothing hands the next cycle to the tester, and one that touched a test is refused", (t) => {
  const atRefactor = turn(turn(state(), "red", "aaa"), "green", "bbb");
  const run = build(t, atRefactor);
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const unchanged = check(run, said("unchanged", { smell: "", refactoring: "" }));
  assert.deepEqual([unchanged.outcome, unchanged.detail, roleOf(saved(run.dir))], ["unchanged", "unchanged said", "test"]);

  const again = build(t, atRefactor);
  cli(["next", `--dir=${again.dir}`, `--repo=${again.repo}`], again.repo);
  mkdirSync(join(again.repo, "UnitTests"));
  writeFileSync(join(again.repo, "UnitTests", "BoxTests.cs"), "// renamed\n");
  const touched = check(again, said("refactored", { smell: "long method", refactoring: "Extract Method" }));
  assert.equal(touched.outcome, "wrong");
  assert.match(touched.detail, /the refactorer changed the tests/u);
  assert.equal(existsSync(join(again.repo, "UnitTests", "BoxTests.cs")), false);
});
