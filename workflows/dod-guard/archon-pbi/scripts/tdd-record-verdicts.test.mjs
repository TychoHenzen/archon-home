// What the build keeps of a saved expected-output file it recorded again
// (tdd-record.mjs, archon-home #90). tdd-record.test.mjs replays the whole
// build on a stand-in checkout; these cases pin each check on its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as record from "./tdd-record.mjs";

const SAVED = "UnitTests/Generation/Snapshots/seed-1234.json";
const WORDS = "its galley holds a galley kit";

const judged = (words, stray = []) =>
  record.recordedVerdict({
    recorded: [SAVED],
    stray,
    words,
    issue: 138,
    failed: "dotnet test failed: Define_Seed1234",
  });

test("recordedVerdict keeps recorded files only with the issue's words", () => {
  assert.equal(judged(WORDS), null);
  const unnamed = judged("").detail;
  assert.ok(unnamed.startsWith(`your change alters what ${SAVED} holds, `));
  assert.match(unnamed, /the tester named no words of #138 that call for /u);
  assert.match(unnamed, /The gate saw: dotnet test failed: Define_Seed1234$/u);
});

test("recordedVerdict refuses a record that left the saved folders", () => {
  const stray = judged(WORDS, ["Core/Log.txt"]);
  const start = "recording the saved files again also changed paths ";
  assert.ok(stray.detail.startsWith(`${start}outside them: Core/Log.txt. `));
});

test("recordedNote names the recorded files and quotes the words", () => {
  assert.equal(
    record.recordedNote({ recorded: [SAVED], words: WORDS, issue: 138 }),
    `Recorded again by the build from the new code: ${SAVED}.\n` +
      `#138 calls for this change: "${WORDS}"`,
  );
});

test("pathsUnder and pathsOutside split paths by the saved folders", () => {
  const folders = ["UnitTests/Generation/Snapshots/"];
  const paths = [`${folders[0]}a.json`, "Core/a.cs"];
  assert.deepEqual(record.pathsUnder(paths, folders), [paths[0]]);
  assert.deepEqual(record.pathsOutside(paths, folders), [paths[1]]);
});
