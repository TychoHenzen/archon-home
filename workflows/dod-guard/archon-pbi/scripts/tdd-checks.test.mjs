import assert from "node:assert/strict";
import { test } from "node:test";
import {
  caseCount,
  caseVerdict,
  failingSmoke,
  failures,
  frameVerdict,
  insideTests,
  linesRemoved,
  oneLine,
  outsideTests,
  pathsOutside,
  pathsUnder,
  recordedNote,
  recordedVerdict,
  redVerdict,
  refactoredTestsVerdict,
  rerecordVerdict,
  testCounts,
} from "./tdd-checks.mjs";

const diff = (...lines) => ["diff --git a/UnitTests/BoxTests.cs b/UnitTests/BoxTests.cs", "--- a/UnitTests/BoxTests.cs", "+++ b/UnitTests/BoxTests.cs", "@@ -1,0 +2,3 @@", ...lines].join("\n");

test("caseCount counts each [Fact], [Property] and [InlineData] row the diff adds or removes", () => {
  assert.deepEqual(caseCount(diff("+    [Fact]", '+    [Trait("Example", "E1")]', "+    public void Shows() {}")), { added: 1, removed: 0, hidden: false });
  assert.deepEqual(caseCount(diff("+    [Theory]", "+    [InlineData(1)]", "+    [InlineData(2)]")), { added: 2, removed: 0, hidden: false });
  assert.deepEqual(caseCount(diff('+    [Fact, Trait("Example", "E1")]', "-    [Property(MaxTest = 10)]")), { added: 1, removed: 1, hidden: false });
  assert.deepEqual(caseCount(diff("+    [Theory]", "+    [MemberData(nameof(Cases))]")), { added: 0, removed: 0, hidden: true });
  assert.deepEqual(caseCount(diff('+        var text = "[Fact]";', "+    // [Fact] in a comment")), { added: 0, removed: 0, hidden: false });
});

test("linesRemoved adds up the existing lines a numstat says the turn changed or removed", () => {
  assert.equal(linesRemoved("12\t0\tUnitTests/BoxTests.cs\n"), 0, "a turn that only adds lines edits no existing test");
  assert.equal(linesRemoved("3\t2\tUnitTests/BoxTests.cs\r\n0\t40\tUnitTests/OldTests.cs\n-\t-\tGame/Smoke/Old.res\n"), 43);
  assert.equal(linesRemoved(""), 0);
});

const shape = (cases, { scenes = [], tagged = true, edited = 0, retired = "" } = {}) =>
  caseVerdict({ cases, scenes, smoke: scenes.length > 0, tagged, edited, retired, id: "E1" });

test("caseVerdict takes at most one case more than the turn removes, before anything is built", () => {
  assert.equal(shape({ added: 1, removed: 0, hidden: false }), null);
  assert.equal(shape({ added: 0, removed: 0, hidden: false }, { scenes: ["BoxShows"], tagged: false }), null, "a smoke scene needs no trait");
  assert.match(shape({ added: 1, removed: 0, hidden: false }, { scenes: ["BoxShows"] }).detail, /adds 2 more test cases than it removes\. Add at most one/u);
  assert.match(shape({ added: 1, removed: 0, hidden: true }).detail, /\[MemberData\] or \[ClassData\]/u);
  assert.match(shape({ added: 1, removed: 0, hidden: false }, { tagged: false }).detail, /no unit test file the turn changed carries \[Trait\("Example", "E1"\)\]/u);
});

test("caseVerdict lets the tester rewrite or remove existing cases once it says why", () => {
  const why = "BinStrippedTests: the issue removes the credit to the bins";
  assert.equal(shape({ added: 1, removed: 3, hidden: false }, { edited: 40, retired: why }), null, "a new case with three old ones removed");
  assert.equal(shape({ added: 0, removed: 0, hidden: false }, { edited: 2, retired: why }), null, "an old case rewritten in place is the turn's case");
  assert.equal(shape({ added: 2, removed: 1, hidden: false }, { edited: 1, retired: why }), null, "a changed [InlineData] row counts as one out, one in");
  assert.match(shape({ added: 1, removed: 1, hidden: false }, { edited: 9 }).detail, /changed or removed 9 line\(s\) of existing tests and gave no reason\. Name in `retired`/u);
  assert.match(shape({ added: 1, removed: 0, hidden: false }, { edited: 1, retired: "  " }).detail, /gave no reason/u);
});

const built = (output = "") => ({ ok: output === "", output });
const runOf = (failed, total) => ({ failed, total, output: `Failed: ${failed}, Passed: ${total - failed}, Skipped: 0, Total: ${total}` });
const verdict = (input) => redVerdict({ scene: "", all: null, own: null, smoke: null, id: "E1", ...input });

test("redVerdict takes the example's cases failing, or not compiling for a name the code lacks", () => {
  const missing = built("A.cs(3,5): error CS0246: The type or namespace name 'Box' could not be found");
  assert.equal(verdict({ build: missing }).outcome, "red");
  const red = verdict({ build: built(), all: runOf(1, 40), own: runOf(1, 1) });
  assert.equal(red.outcome, "red");
  assert.match(red.detail, /^1 test\(s\) of E1 fail: Failed: 1/u);
  const rewritten = verdict({ build: built(), all: runOf(3, 40), own: runOf(3, 4) });
  assert.equal(rewritten.outcome, "red", "a new case and two rewritten ones may fail together");
  const failing = { failing: ["BoxShows"], output: "BoxShows never printed SMOKE OK" };
  const smoke = verdict({ build: built(), all: runOf(0, 40), own: runOf(0, 0), scene: "BoxShows", smoke: failing });
  assert.equal(smoke.outcome, "red");
  const changed = verdict({ build: built(), all: runOf(1, 40), own: runOf(1, 1), smoke: { failing: ["StripBenchSmoke"], output: "" } });
  assert.match(changed.detail, /^1 test\(s\) of E1 fail: .*\nthe smoke check\(s\) StripBenchSmoke fail/su, "a rewritten smoke check may fail beside the unit case");
});

test("redVerdict refuses a broken test, a turn nothing fails after, and an untagged failure", () => {
  const syntax = built("A.cs(3,5): error CS1002: ; expected\nA.cs(4,1): error CS0246: missing");
  assert.match(verdict({ build: syntax }).detail, /for a reason other than a missing name/u);
  assert.match(verdict({ build: built(), all: runOf(0, 0), own: runOf(0, 0) }).detail, /printed no result/u);
  assert.match(verdict({ build: built(), all: runOf(0, 41), own: runOf(0, 1) }).detail, /every test passes already/u);
  assert.match(verdict({ build: built(), all: runOf(2, 41), own: runOf(1, 1) }).detail, /^1 failing unit test\(s\) do not carry \[Trait\("Example", "E1"\)\]/u);
  assert.match(verdict({ build: built(), all: runOf(1, 41), own: runOf(0, 1) }).detail, /^1 failing unit test\(s\) do not carry/u);
  const smoke = (failing, all = runOf(0, 40)) => verdict({ build: built(), all, own: runOf(0, 0), scene: "BoxShows", smoke: { failing, output: "" } }).detail;
  assert.match(smoke([]), /BoxShows passes already/u);
  assert.match(smoke(["BoxShows"], runOf(1, 40)), /1 failing unit test\(s\) do not carry/u);
  assert.match(verdict({ build: built(), all: runOf(0, 40), own: runOf(0, 0), smoke: { failing: [], output: "" } }).detail, /every test passes already/u);
});

test("failures drops dotnet test's banner and starts at the first failing test", () => {
  const run = "Test run for C:\\w\\UnitTests.dll\r\nVSTest version 17.11.1 (x64)\r\n\r\n  Failed WriteOff.UnitTests.BoxTests.Shows [7 ms]\r\n  Error Message:\r\n   Assert.Equal() Failure";
  assert.equal(failures(run), "Failed WriteOff.UnitTests.BoxTests.Shows [7 ms]\r\n  Error Message:\r\n   Assert.Equal() Failure");
  assert.equal(failures(`  Failed A.B [1 ms]\n${"x".repeat(50)}`, 20), "Failed A.B [1 ms]\nxx...");
  assert.equal(failures("Failed: 1, Passed: 2"), "Failed: 1, Passed: 2", "a summary with no failing test stays whole");
});

test("testCounts reads dotnet test's summary and counts nothing without one", () => {
  assert.deepEqual(testCounts("Failed!  - Failed:     2, Passed:     1, Skipped:     0, Total:     3"), { failed: 2, total: 3 });
  assert.deepEqual(testCounts("No test matches the given testcase filter"), { failed: 0, total: 0 });
});

test("failingSmoke reads the scene names the smoke runner says never passed", () => {
  assert.deepEqual(failingSmoke("Running BoxShows\nBoxShows never printed SMOKE OK\nOther never printed SMOKE OK\nSmoke run failed"), ["BoxShows", "Other"]);
  assert.deepEqual(failingSmoke("Smoke run passed."), []);
});

test("refactoredTestsVerdict lets a refactoring restructure tests but keeps the same cases and scenes", () => {
  const kept = (cases, scenes = { added: 0, removed: 0 }) => refactoredTestsVerdict({ cases, scenes });
  assert.equal(kept({ added: 0, removed: 0, hidden: false }), null, "a rename or an extracted helper touches no case");
  assert.equal(kept({ added: 2, removed: 2, hidden: false }, { added: 1, removed: 1 }), null, "cases moved to another file, and a renamed scene");
  assert.match(kept({ added: 0, removed: 1, hidden: false }).detail, /added 0 unit test case\(s\) and removed 1.*the tester's step/u);
  assert.match(kept({ added: 1, removed: 0, hidden: false }).detail, /added 1 unit test case\(s\) and removed 0/u);
  assert.match(kept({ added: 0, removed: 0, hidden: false }, { added: 0, removed: 1 }).detail, /added 0 smoke scene\(s\) and removed 1/u);
  assert.match(kept({ added: 1, removed: 1, hidden: true }).detail, /\[MemberData\] or \[ClassData\]/u);
});

const ROOTS = ["UnitTests/", "Game/Smoke/"];

test("the tester stays in the test folders and the other roles out of them, Godot sidecars aside", () => {
  const changed = ["UnitTests/BoxTests.cs", "Game/Smoke/Box.tscn", "Game/Smoke/Box.cs.uid", "Core/Box.cs"];
  assert.deepEqual(outsideTests(changed, ROOTS), ["Core/Box.cs"]);
  assert.deepEqual(insideTests(changed, ROOTS), ["UnitTests/BoxTests.cs", "Game/Smoke/Box.tscn"]);
});

test("frameVerdict keeps a frame declaration only with nothing changed and a render check to show the example", () => {
  const frame = (changed, rendered = true, summary = "a shader draws the fade") =>
    frameVerdict({ changed, rendered, id: "E2", repository: "o/r", summary });
  assert.deepEqual(frame([]), { outcome: "frame", detail: "a shader draws the fade" });
  assert.deepEqual(frame([], true, " "), { outcome: "frame", detail: "only a rendered frame of the game can show E2" });
  assert.equal(frame(["UnitTests/BeamTests.cs"]).outcome, "wrong");
  assert.match(frame(["UnitTests/BeamTests.cs"]).detail, /declared E2 frame-only but changed files: UnitTests\/BeamTests\.cs\. A frame turn changes nothing\./u);
  assert.deepEqual(frame([], false), {
    outcome: "blocked",
    detail: "the tester found that only a rendered frame of the game can show E2, but o/r has no render check that would show it.",
  });
});

test("oneLine flattens a session's words and clips them for a commit subject", () => {
  assert.equal(oneLine("  Replace\nConditional   with Strategy "), "Replace Conditional with Strategy");
  assert.equal(oneLine("x".repeat(80), 10), "xxxxxxx...");
  assert.equal(oneLine(undefined), "");
});

// The issue's words that call for a saved expected-output file to change
// (archon-home #90). write-off #138's Request is a blockquote, and a quote
// may start mid-sentence or carry the issue's typographic quote marks.
test("rerecordVerdict takes the issue's own words, in at least three words, and nothing else", () => {
  const body = "## Request\n\n> Layer 4 furnishes rooms from hand-built room kits\n> (galley, bunks).\n\n- [ ] Keeps: the same seed gives the \u201csame\u201d ship";
  const verdict = (words) => rerecordVerdict({ body, words, issue: 138 });
  assert.deepEqual(verdict(""), { words: "" });
  assert.deepEqual(verdict(undefined), { words: "" });
  assert.deepEqual(verdict('  "furnishes rooms from hand-built room kits (galley,  bunks)."  '), {
    words: "furnishes rooms from hand-built room kits (galley, bunks).",
  });
  assert.deepEqual(verdict('The same seed gives the "same" ship'), { words: 'The same seed gives the "same" ship' });
  assert.match(verdict("room kits").wrong.detail, /^`rerecord` quotes only "room kits"\. Quote at least 3 words of #138/u);
  assert.match(verdict("adds a galley and a mess").wrong.detail, /^`rerecord` quotes words that #138 does not hold: "adds a galley and a mess"\./u);
});

test("recordedVerdict keeps recorded files only with the issue's words, and nothing recorded outside the saved folders", () => {
  const saved = "UnitTests/Generation/Snapshots/seed-1234.json";
  const verdict = (words, stray = []) =>
    recordedVerdict({ recorded: [saved], stray, words, issue: 138, failed: "dotnet test failed: Define_Seed1234" });
  assert.equal(verdict("its galley holds a galley kit"), null);
  assert.match(
    verdict("").detail,
    /^your change alters what UnitTests\/Generation\/Snapshots\/seed-1234\.json holds, .* the tester named no words of #138 .* The gate saw: dotnet test failed: Define_Seed1234$/u,
  );
  assert.match(verdict("its galley holds a galley kit", ["Core/Log.txt"]).detail, /^recording the saved files again also changed paths outside them: Core\/Log\.txt\./u);
  assert.equal(
    recordedNote({ recorded: [saved], words: "its galley holds a galley kit", issue: 138 }),
    `Recorded again by the build from the new code: ${saved}.\n#138 calls for this change: "its galley holds a galley kit"`,
  );
  const paths = ["UnitTests/Generation/Snapshots/a.json", "Core/a.cs"];
  assert.deepEqual(pathsUnder(paths, ["UnitTests/Generation/Snapshots/"]), ["UnitTests/Generation/Snapshots/a.json"]);
  assert.deepEqual(pathsOutside(paths, ["UnitTests/Generation/Snapshots/"]), ["Core/a.cs"]);
});

