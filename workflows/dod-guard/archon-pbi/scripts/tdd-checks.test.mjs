import assert from "node:assert/strict";
import { test } from "node:test";
import { caseCount, caseVerdict, failingSmoke, failures, frameVerdict, insideTests, oneLine, outsideTests, redVerdict, testCounts } from "./tdd-checks.mjs";

const diff = (...lines) => ["diff --git a/UnitTests/BoxTests.cs b/UnitTests/BoxTests.cs", "--- a/UnitTests/BoxTests.cs", "+++ b/UnitTests/BoxTests.cs", "@@ -1,0 +2,3 @@", ...lines].join("\n");

test("caseCount counts each [Fact], [Property] and [InlineData] row the diff adds or removes", () => {
  assert.deepEqual(caseCount(diff("+    [Fact]", '+    [Trait("Example", "E1")]', "+    public void Shows() {}")), { added: 1, removed: 0, hidden: false });
  assert.deepEqual(caseCount(diff("+    [Theory]", "+    [InlineData(1)]", "+    [InlineData(2)]")), { added: 2, removed: 0, hidden: false });
  assert.deepEqual(caseCount(diff('+    [Fact, Trait("Example", "E1")]', "-    [Property(MaxTest = 10)]")), { added: 1, removed: 1, hidden: false });
  assert.deepEqual(caseCount(diff("+    [Theory]", "+    [MemberData(nameof(Cases))]")), { added: 0, removed: 0, hidden: true });
  assert.deepEqual(caseCount(diff('+        var text = "[Fact]";', "+    // [Fact] in a comment")), { added: 0, removed: 0, hidden: false });
});

const shape = (cases, scenes = [], tagged = true) => caseVerdict({ cases, scenes, tagged, id: "E1" });

test("caseVerdict takes exactly one new case and nothing removed, before anything is built", () => {
  assert.equal(shape({ added: 1, removed: 0, hidden: false }), null);
  assert.equal(shape({ added: 0, removed: 0, hidden: false }, ["BoxShows"], false), null, "a smoke scene needs no trait");
  assert.match(shape({ added: 0, removed: 0, hidden: false }).detail, /added no test case/u);
  assert.match(shape({ added: 1, removed: 0, hidden: false }, ["BoxShows"]).detail, /added 2 test cases\. Add exactly one/u);
  assert.match(shape({ added: 1, removed: 1, hidden: false }).detail, /removed 1 existing test case/u);
  assert.match(shape({ added: 1, removed: 0, hidden: true }).detail, /\[MemberData\] or \[ClassData\]/u);
  assert.match(shape({ added: 1, removed: 0, hidden: false }, [], false).detail, /does not carry \[Trait\("Example", "E1"\)\]/u);
});

const built = (output = "") => ({ ok: output === "", output });
const runOf = (failed, total) => ({ failed, total, output: `Failed: ${failed}, Passed: ${total - failed}, Skipped: 0, Total: ${total}` });
const verdict = (input) => redVerdict({ scene: "", all: null, own: null, smoke: null, id: "E1", ...input });

test("redVerdict takes the one new case failing, or not compiling for a name the code lacks", () => {
  const missing = built("A.cs(3,5): error CS0246: The type or namespace name 'Box' could not be found");
  assert.equal(verdict({ build: missing }).outcome, "red");
  const red = verdict({ build: built(), all: runOf(1, 40), own: runOf(1, 1) });
  assert.equal(red.outcome, "red");
  assert.match(red.detail, /^the new test fails: Failed: 1/u);
  const smoke = verdict({ build: built(), all: runOf(0, 40), scene: "BoxShows", smoke: { failing: ["BoxShows"], output: "BoxShows never printed SMOKE OK" } });
  assert.equal(smoke.outcome, "red");
});

test("redVerdict refuses a broken test, a passing one, a broken neighbour and an untagged failure", () => {
  const syntax = built("A.cs(3,5): error CS1002: ; expected\nA.cs(4,1): error CS0246: missing");
  assert.match(verdict({ build: syntax }).detail, /for a reason other than a missing name/u);
  assert.match(verdict({ build: built(), all: runOf(0, 0), own: runOf(0, 0) }).detail, /printed no result/u);
  assert.match(verdict({ build: built(), all: runOf(0, 41), own: runOf(0, 1) }).detail, /passes already/u);
  assert.match(verdict({ build: built(), all: runOf(2, 41), own: runOf(1, 1) }).detail, /^2 unit tests fail, and only the new one may/u);
  assert.match(verdict({ build: built(), all: runOf(1, 41), own: runOf(0, 1) }).detail, /is not the new test tagged/u);
  const smoke = (failing, all = runOf(0, 40)) => verdict({ build: built(), all, scene: "BoxShows", smoke: { failing, output: "" } }).detail;
  assert.match(smoke([]), /BoxShows passes already/u);
  assert.match(smoke(["BoxShows", "Other"]), /other smoke checks fail too.*Other/u);
  assert.match(smoke(["BoxShows"], runOf(1, 40)), /1 unit test\(s\) fail/u);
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
