// A follow-up whose reads fail while collect looks for the ones that are due
// (E4 and E5 of #162): one bad reference never stops the others.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gather } from "./collect.mjs";
import { board, closed, NOW } from "./testing/collect-board.mjs";
import { fakeGitHub } from "./testing/github.mjs";

test("a follow-up whose followed issue cannot be read says why, and the others are still checked", () => {
  // #200 does not exist or is out of reach, so the fake answers "issue not found" for it.
  const github = fakeGitHub({ followed: { "o/r#201": closed("2026-12-01T12:00:00Z") } });
  const { due, waiting } = gather(github.run, { repository: "o/r", classified: board(), now: NOW });
  assert.deepEqual(due.map(({ issue: number }) => number), [8]);
  assert.equal(waiting.length, 1);
  assert.match(waiting[0], /^#7 cannot be checked, since reading #200, which #7 follows failed: issue not found$/u);
});

test("a connection lost while reading still ends the tick, for collect to wait out", () => {
  const github = fakeGitHub();
  const offline = { status: 1, stdout: "", stderr: "error connecting to api.github.com" };
  const lost = (command, args) => (args[0] === "issue" ? offline : github.run(command, args));
  const read = () => gather(lost, { repository: "o/r", classified: board(), now: NOW });
  assert.throws(read, /error connecting to api\.github\.com/u);
});
