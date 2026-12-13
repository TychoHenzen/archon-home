import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { branchName } from "./build-start.mjs";
import { examplesFrom } from "./spec.mjs";
import {
  abandoned,
  begin,
  briefFor,
  cappedCommit,
  cappedNote,
  closeCapped,
  cycleCounts,
  doneIds,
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

// On 2026-12-06 write-off #126's tester could not write a failing test for
// a beam that fades, which a shader draws, and refinement moved the example
// to a Measured: line that no stage builds. The fade never got built.
test("a frame example goes to the implementer with the tester's reason, and its built change closes it with no refactor", () => {
  const framed = turn(state(), "frame");
  assert.deepEqual([roleOf(framed), framed.red, framed.turn.frame], ["implement", null, "frame detail"]);
  const retried = turn(framed, "wrong");
  assert.deepEqual([roleOf(retried), retried.turn.frame, retried.turn.tries], ["implement", "frame detail", ["wrong detail"]]);
  const built = turn(retried, "built", "fff");
  assert.deepEqual([built.examples[0].done, built.examples[0].cycles, roleOf(built), nextTurn(built).id], [true, 0, "test", "E2"]);
  assert.equal(built.turn.frame, undefined, "the next example's turns are ordinary ones");
  const afterCases = turn(turn(cycle(state()), "frame"), "built", "fff");
  assert.deepEqual([afterCases.examples[0].done, afterCases.examples[0].cycles], [true, 1], "the rest of a tested example can be frame-only too");
});

test("a frame declaration handed back returns to the tester and counts against its tries", () => {
  const back = turn(turn(state(), "frame"), "handback");
  assert.deepEqual([roleOf(back), back.turn.frame, back.red], ["test", undefined, null]);
  assert.deepEqual(back.turn.tries, ["the implementer handed your frame declaration back: handback detail"]);
});

test("a session that says the example cannot be done blocks it at once", () => {
  const stopped = nextTurn(turn(state(), "blocked"));
  assert.equal(stopped.state, "blocked");
  assert.equal(stopped.blocked, "The tester for E1 (one box) of #5 stopped: blocked detail");
});

// Write-off #68's build spent ten cycles and over seven hours on one example
// on 2026-12-03, so an example now gets three passing cases at most.
test("an example closes after the refactor of its third passing case, and the tester starts the next one", () => {
  assert.equal(MAX_CYCLES, 3);
  const almost = state({ E1: MAX_CYCLES - 1 });
  const closed = cycle(almost);
  assert.deepEqual([closed.examples[0].done, closed.examples[0].blocked, closed.capped], [true, "", ["E1"]]);
  assert.deepEqual(nextTurn(closed), { state: "run", role: "test", id: "E2", name: "two boxes" });
  const green = turn(turn(almost, "red", "aaa"), "green", "bbb");
  const skipped = turn(turn(green, "wrong"), "wrong");
  assert.deepEqual([skipped.examples[0].done, skipped.capped], [true, ["E1"]], "a skipped last refactor closes it too");
  const short = cycle(state({ E1: MAX_CYCLES - 2 }));
  assert.deepEqual([short.examples[0].done, short.capped, nextTurn(short).id], [false, [], "E1"]);
});

test("a resumed build closes an example already at or over the limit, and leaves one its own commit closed", () => {
  const examples = examplesFrom(body(TWO));
  const start = (done, cycles) => newState({ issue: 68, repository: "o/r", branch: "b", base: "main", examples, done, cycles });
  const resumed = start(new Set(), { E1: 10, E2: 1 });
  assert.deepEqual(
    [resumed.capped, resumed.examples.map(({ done }) => done), nextTurn(resumed).id],
    [["E1"], [true, false], "E2"],
  );
  assert.deepEqual(start(new Set(["E1"]), { E1: 4 }).capped, [], "a covered example needs no second closing commit");
  assert.deepEqual(start(new Set(), { E1: MAX_CYCLES, E2: MAX_CYCLES }).capped, ["E1", "E2"]);
});

test("the closing commit carries the Example trailer, and the note says why the build moved on", () => {
  const capped = cycle(state({ E1: MAX_CYCLES - 1 }));
  const [subject, message] = cappedCommit(capped, "E1");
  assert.equal(subject, "Close E1 at the cycle limit: one box (#5)");
  assert.match(message, /^E1 has 3 passing test cases, the most one example gets \(MAX_CYCLES 3\)\.\n\nExample: E1$/u);
  const note = cappedNote(capped, "E1");
  assert.match(note, /^## E1 closed at the cycle limit\n\nE1 \(one box\) reached the test-first build's limit of 3 passing test cases/u);
  assert.match(note, /went on to the next example, so #5 can reach its pull request\./u);
});

// A writer that records what closeCapped asks of it, and fails where told.
function writer(fail = {}) {
  const writes = [];
  return {
    writes,
    commit: ([subject]) => writes.push(`commit ${subject}`),
    push: (branch) => {
      if (fail.push) {
        throw new Error("the remote rejected the push");
      }
      writes.push(`push ${branch}`);
      return "abcdef1234";
    },
    reset: (branch) => writes.push(`reset ${branch}`),
    note: ({ repository, issue, body: note }) => {
      if (fail.note) {
        throw new Error("gh is offline");
      }
      writes.push(`note ${repository}#${issue} ${note.split("\n")[0]}`);
    },
  };
}

test("closeCapped commits, pushes and notes every capped example once, and tells the next role", () => {
  const unchanged = state();
  const idle = writer();
  assert.equal(closeCapped(unchanged, idle), unchanged, "a state with nothing capped is left as it is");
  assert.deepEqual(idle.writes, []);

  const both = newState({ issue: 5, repository: "o/r", branch: BRANCH, base: "main", examples: examplesFrom(body(TWO)), done: new Set(), cycles: { E1: 3, E2: 5 } });
  const written = writer();
  const closed = closeCapped(both, written);
  assert.deepEqual(written.writes, [
    "commit Close E1 at the cycle limit: one box (#5)",
    "commit Close E2 at the cycle limit: two boxes (#5)",
    `push ${BRANCH}`,
    "note o/r#5 ## E1 closed at the cycle limit",
    "note o/r#5 ## E2 closed at the cycle limit",
  ]);
  assert.deepEqual([closed.capped, nextTurn(closed)], [[], { state: "done" }]);
  assert.deepEqual(
    closed.log.map(({ role, id, outcome, sha }) => [role, id, outcome, sha]),
    [
      ["workflow", "E1", "capped", "abcdef1234"],
      ["workflow", "E2", "capped", "abcdef1234"],
    ],
  );

  const next = closeCapped(cycle(state({ E1: MAX_CYCLES - 1 }), "kept"), writer());
  const brief = briefFor(next, { file: "E2.md", head: "abcdef1234" });
  assert.match(brief, /- The workflow closed the example at the cycle limit on E1 in commit abcdef12: E1 has 3 or more passing cases/u);
  assert.match(brief, /Add the one test case that starts E2/u);
});

test("a failed note stops nothing, and a failed push blocks the examples with the closing commits dropped", () => {
  const capped = cycle(state({ E1: MAX_CYCLES - 1 }));
  const unnoted = closeCapped(capped, writer({ note: true }));
  assert.deepEqual([unnoted.examples[0].done, nextTurn(unnoted).id], [true, "E2"]);
  assert.match(unnoted.log.at(-1).detail, /; the note on #5 failed: gh is offline$/u);

  const failing = writer({ push: true });
  const unpushed = closeCapped(capped, failing);
  assert.deepEqual(failing.writes, ["commit Close E1 at the cycle limit: one box (#5)", `reset ${BRANCH}`]);
  assert.deepEqual([unpushed.capped, unpushed.examples[0].done], [[], false]);
  const stopped = nextTurn(unpushed);
  assert.deepEqual([stopped.state, stopped.id], ["blocked", "E1"]);
  assert.match(stopped.blocked, /could not push the commit that closes E1 of #5 at the cycle limit: the remote rejected the push$/u);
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
  assert.match(
    first,
    /Add the one test case that starts E1: its simplest case, failing\. When only a rendered frame of the game can show what is left of E1, declare `frame` instead\. When an existing test expects what #5 changes or removes, rewrite or remove it on this turn and say so in `retired`\. When E1 changes what a saved expected-output file holds, such as a generated ship a test compares with a committed file, quote in `rerecord` the words of #5 that call for that change\. E1 gets at most 3 passing cases, and this is case 1 of 3\.\n/u,
  );
  const afterCycle = cycle(state(), "kept");
  const tester = briefFor(afterCycle, { file: "E1.md", head: "ccc" });
  assert.match(tester, /- The implementer made the failing test pass on E1 in commit bbb: green detail/u);
  assert.match(tester, /- The refactorer refactored on E1 in commit ccc: kept detail/u);
  assert.doesNotMatch(tester, /added a failing test/u, "the tester's own turn is not news to it");
  assert.match(tester, /or declare E1 covered when its 1 passing case\(s\) already pin everything/u);
  assert.match(tester, /this is case 2 of 3\.\n/u);
  const last = briefFor(cycle(afterCycle), { file: "E1.md", head: "ccc" });
  assert.match(last, /this is case 3 of 3\. It is the last: once it passes, the build closes E1 as done\./u);
  const implementer = briefFor(turn(afterCycle, "red", "f00ba12345"), { file: "E1.md", head: "f00ba12345" });
  assert.match(implementer, /The test is in commit f00ba123 \(`git show f00ba12345`\)\. The check saw: red detail/u);
  const framed = briefFor(turn(state(), "frame"), { file: "E1.md", head: "abc" });
  assert.match(framed, /^# Your turn as the implementer\n/u);
  assert.match(framed, /- The tester found that only a rendered frame of the game can show the example on E1: frame detail/u);
  assert.match(framed, /only a rendered frame of the game can show what is left of E1, so no test pins it\. The tester said: frame detail Build that/u);
  assert.match(framed, /the render check renders the game before and after your change/u);
  assert.doesNotMatch(framed, /git show/u);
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
// The cycle limit's note goes through gh, so no command here may reach
// GitHub: gh finds no login and an unreachable host, and the note fails.
const GH_HOME = mkdtempSync(join(tmpdir(), "tdd-gh-"));
after(() => rmSync(GH_HOME, { recursive: true, force: true }));
const OFFLINE = Object.fromEntries(
  Object.entries({ ...process.env, GH_CONFIG_DIR: GH_HOME, GH_HOST: "github.invalid" }).filter(
    ([key]) => !["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"].includes(key.toUpperCase()),
  ),
);
const cli = (args, cwd) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: OFFLINE });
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

const said = (outcome, extra = {}) => JSON.stringify({ outcome, summary: `${outcome} said`, ...extra });
// The check node writes the turn's output to the state folder and passes its
// path, never the output itself.
function check({ repo, dir }, result) {
  const file = join(dir, "attempt.json");
  writeFileSync(file, result);
  return cli(["check", `--dir=${dir}`, `--repo=${repo}`, "--repository=TychoHenzen/write-off", `--result=${file}`], repo);
}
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

// The scratch checkout has no solution to build, so a turn whose shape is
// accepted goes on to the compile and is refused there.
test("the tester may remove an old test the issue makes wrong, once it says why", (t) => {
  const run = build(t, state());
  mkdirSync(join(run.repo, "UnitTests"));
  writeFileSync(join(run.repo, "UnitTests", "OldTests.cs"), "class OldTests\n{\n    [Fact]\n    public void CreditsTheBins() {}\n}\n");
  commitAll(run.repo, "an old test");
  const retire = () => {
    cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
    rmSync(join(run.repo, "UnitTests", "OldTests.cs"));
    writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), 'class BoxTests\n{\n    [Fact]\n    [Trait("Example", "E1")]\n    public void LeavesTheBinsEmpty() {}\n}\n');
  };
  retire();
  const silent = check(run, said("done", { retired: "" }));
  assert.equal(silent.outcome, "wrong");
  assert.match(silent.detail, /changed or removed 5 line\(s\) of existing tests and gave no reason/u);
  assert.equal(existsSync(join(run.repo, "UnitTests", "OldTests.cs")), true, "the refused turn's removal is undone");
  retire();
  const reasoned = check(run, said("done", { retired: "OldTests.CreditsTheBins: the issue removes the credit to the bins" }));
  assert.match(reasoned.detail, /^the test does not compile, for a reason other than a missing name/u, "the removal itself is accepted");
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

// E5: check reads the turn's output from the state folder, not its command
// line, so an implementer's turn over 40,000 characters (Windows refuses a
// command line over 32,767) is still judged on what it declared.
test("check judges a 40,000-character turn from a file", (t) => {
  const run = build(t, state());
  const pushedHead = git(run.repo, ["rev-parse", "HEAD"]);
  mkdirSync(join(run.repo, "UnitTests"));
  writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), "// a red test\n");
  commitAll(run.repo, "Test E1: one box (#5)");
  writeFileSync(join(run.dir, "state.json"), JSON.stringify(turn(state(), "red", git(run.repo, ["rev-parse", "HEAD"]))));
  assert.equal(cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo).role, "implement");
  const summary = "The test asks for a box the generator cannot make, so I hand it back. ".repeat(600).trim();
  const long = said("handback", { summary });
  assert.ok(long.length > 40_000);
  const verdict = check(run, long);
  assert.deepEqual([verdict.role, verdict.outcome], ["implement", "handback"]);
  assert.ok(verdict.detail.startsWith("The test asks for a box the generator cannot make"));
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), pushedHead, "the red commit is gone");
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

test("a frame declaration that changed nothing hands the example to the implementer, and one that changed files is refused", (t) => {
  const run = build(t, state());
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const verdict = check(run, said("frame"));
  assert.deepEqual([verdict.outcome, verdict.detail], ["frame", "frame said"]);
  const next = cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  assert.deepEqual([next.role, next.id], ["implement", "E1"]);
  assert.match(readFileSync(next.brief, "utf8"), /so no test pins it\. The tester said: frame said Build that/u);

  const again = build(t, state());
  cli(["next", `--dir=${again.dir}`, `--repo=${again.repo}`], again.repo);
  mkdirSync(join(again.repo, "UnitTests"));
  writeFileSync(join(again.repo, "UnitTests", "BoxTests.cs"), "// a test\n");
  const refused = check(again, said("frame"));
  assert.equal(refused.outcome, "wrong");
  assert.match(refused.detail, /the tester declared E1 frame-only but changed files: UnitTests/u);
  assert.equal(existsSync(join(again.repo, "UnitTests", "BoxTests.cs")), false);
});

test("covered is refused for an example with no passing case", (t) => {
  const run = build(t, state());
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const verdict = check(run, said("covered"));
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /no test case of E1 passes yet/u);
});

test("a refactorer that changed nothing hands the next cycle to the tester, and one that added a test case is refused", (t) => {
  const atRefactor = turn(turn(state(), "red", "aaa"), "green", "bbb");
  const run = build(t, atRefactor);
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const unchanged = check(run, said("unchanged", { smell: "", refactoring: "" }));
  assert.deepEqual([unchanged.outcome, unchanged.detail, roleOf(saved(run.dir))], ["unchanged", "unchanged said", "test"]);

  const again = build(t, atRefactor);
  cli(["next", `--dir=${again.dir}`, `--repo=${again.repo}`], again.repo);
  mkdirSync(join(again.repo, "UnitTests"));
  writeFileSync(join(again.repo, "UnitTests", "BoxTests.cs"), "class BoxTests\n{\n    [Fact]\n    public void Extra() {}\n}\n");
  const touched = check(again, said("refactored", { smell: "long method", refactoring: "Extract Method" }));
  assert.equal(touched.outcome, "wrong");
  assert.match(touched.detail, /the refactor added 1 unit test case\(s\) and removed 0/u);
  assert.equal(existsSync(join(again.repo, "UnitTests", "BoxTests.cs")), false);
});

// The scratch checkout has no solution to build, so a refactoring of the
// tests that keeps their cases goes on to the gates and is refused there.
test("a refactorer may restructure the tests as long as the same cases remain", (t) => {
  const run = build(t, turn(turn(state(), "red", "aaa"), "green", "bbb"));
  mkdirSync(join(run.repo, "UnitTests"));
  const tests = (name) => `class BoxTests\n{\n    [Fact]\n    public void ${name}() {}\n}\n`;
  writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), tests("Test1"));
  commitAll(run.repo, "a test");
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  writeFileSync(join(run.repo, "UnitTests", "BoxTests.cs"), tests("ShowsOneBox"));
  const renamed = check(run, said("refactored", { smell: "a name that says nothing", refactoring: "Rename" }));
  assert.match(renamed.detail, /^the refactor broke a gate: dotnet format/u, "the test change itself is accepted");
});

// The closing commit pushed for an example the limit closed, read back from origin.
function closingCommit(repo) {
  const [subject, trailer] = ["%s", "%(trailers:key=Example,valueonly)"].map((format) =>
    git(repo, ["log", "-1", `--format=${format}`, `origin/${BRANCH}`]).trim(),
  );
  return [subject, trailer];
}

test("check closes an example after the refactor of its last case, pushes the closing commit and goes on", (t) => {
  const run = build(t, turn(turn(state({ E1: MAX_CYCLES - 1 }), "red", "aaa"), "green", "bbb"));
  cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  const verdict = check(run, said("unchanged", { smell: "", refactoring: "" }));
  assert.equal(verdict.outcome, "unchanged");
  assert.deepEqual(closingCommit(run.repo), ["Close E1 at the cycle limit: one box (#5)", "E1"]);
  const after = saved(run.dir);
  assert.deepEqual([after.examples[0].done, after.capped, nextTurn(after).id, roleOf(after)], [true, [], "E2", "test"]);
  assert.match(after.log.at(-1).detail, /^E1 has 3 or more passing cases, the most one example gets; the note on #5 failed: /u);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("a last refactor that crashed twice is skipped, and the next turn closes the example first", (t) => {
  const green = turn(turn(state({ E1: MAX_CYCLES - 1 }), "red", "aaa"), "green", "bbb");
  const run = build(t, turn(green, "wrong"));
  const head = git(run.repo, ["rev-parse", "HEAD"]);
  writeFileSync(join(run.dir, "state.json"), JSON.stringify(begin(turn(green, "wrong"), { base: head })));
  writeFileSync(join(run.repo, "README.md"), "a half-done refactor\n");
  const next = cli(["next", `--dir=${run.dir}`, `--repo=${run.repo}`], run.repo);
  assert.deepEqual([next.state, next.role, next.id], ["run", "test", "E2"]);
  assert.deepEqual(closingCommit(run.repo), ["Close E1 at the cycle limit: one box (#5)", "E1"]);
  assert.equal(readFileSync(join(run.repo, "README.md"), "utf8"), "boxes\n", "the crashed turn's change is gone");
});
