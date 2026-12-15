// The test-first build records a saved expected-output file again from the
// new code when the issue calls for the change (archon-home #90). Each test
// replays write-off #138's case on a stand-in checkout (testing/hauler.mjs):
// the tester asks for a galley kit, the implementer's change puts one in the
// ship seed 1234 generates, and so the ship no longer matches seed-1234.json.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { examplesFrom } from "./spec.mjs";
import { newState, nextTurn } from "./tdd.mjs";
import { checkTurn } from "./tdd-cli.mjs";
import { BODY, BRANCH, CASE, GALLEY_CASE, GENERATOR, generator, haulerRepo, ISSUE, PROFILE, put, SAVED, WORDS } from "./testing/hauler.mjs";

const CLI = fileURLToPath(new URL("./tdd-cli.mjs", import.meta.url));
const REPOSITORY = "TychoHenzen/write-off";

// The build of #138 at its first turn, with the issue's text where start
// keeps it.
function build(t) {
  const repo = haulerRepo(t);
  const dir = scratch(t, "tdd-hauler-state-");
  mkdirSync(join(dir, "turns"));
  writeFileSync(join(dir, "issue.md"), BODY);
  const state = newState({ issue: ISSUE, repository: REPOSITORY, branch: BRANCH, base: "main", examples: examplesFrom(BODY), done: new Set() });
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { repo, dir };
}

// The workflow's `next` node: begins the turn and writes its brief.
function next({ repo, dir }) {
  const result = spawnSync(process.execPath, [CLI, "next", `--dir=${dir}`, `--repo=${repo}`], { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// The check node writes the turn's output to the state folder and passes its
// path, never the output itself.
function check({ repo, dir }, said, profile = PROFILE) {
  const result = join(dir, "attempt.json");
  writeFileSync(result, JSON.stringify({ summary: `${said.outcome} said`, ...said }));
  return checkTurn({ dir, repo, repository: REPOSITORY, profile, result });
}
const saved = (dir) => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
const at = (repo, ref, path) => git(repo, ["show", `${ref}:${path}`]);

// The tester's turn: the galley case, red, with `rerecord` naming the words
// of #138 that call for the ship to change, or none.
function red(run, rerecord) {
  const turn = next(run);
  assert.deepEqual([turn.role, turn.id], ["test", "E4"]);
  put(run.repo, CASE, GALLEY_CASE);
  const verdict = check(run, { outcome: "done", retired: "", rerecord });
  assert.equal(verdict.outcome, "red", verdict.detail);
  return git(run.repo, ["rev-parse", "HEAD"]);
}

// The implementer's turn: a galley kit in the galley of every hauler.
function furnish(run) {
  const brief = readFileSync(next(run).brief, "utf8");
  put(run.repo, GENERATOR, generator(["galley-kit"]));
  return { brief, verdict: check(run, { outcome: "done" }) };
}

test("E1: replaying write-off #138, the build records seed-1234.json again from the new code, commits it with the implementer's change and goes on", (t) => {
  const run = build(t);
  red(run, WORDS);
  assert.equal(saved(run.dir).examples[0].rerecord, WORDS);
  const { brief, verdict } = furnish(run);
  assert.match(brief, new RegExp(`The tester named these words of #138 as calling for saved expected output to change on E4: "${WORDS}"`, "u"));

  assert.equal(verdict.outcome, "green", verdict.detail);
  assert.equal(verdict.detail, `the case passes with every gate green, with ${SAVED} recorded again from the new code`);
  const head = `origin/${BRANCH}`;
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), git(run.repo, ["rev-parse", head]), "the commit is pushed");
  assert.deepEqual(git(run.repo, ["show", "--name-only", "--format=", head]).split("\n").sort(), [GENERATOR, SAVED]);
  assert.deepEqual(git(run.repo, ["diff", "--name-only", "main", head]).split("\n").sort(), [GENERATOR, CASE, SAVED], "the pull request's changed files");
  assert.deepEqual(JSON.parse(at(run.repo, head, SAVED)), { seed: 1234, quarters: ["bunk", "bunk"], galley: ["galley-kit"] });
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  const after = saved(run.dir);
  assert.deepEqual([after.examples[0].cycles, nextTurn(after).role], [1, "refactor"]);
});

test("E2: the commit that carries the recorded file names it as recorded again by the build and quotes #138's words", (t) => {
  const run = build(t);
  red(run, `"${WORDS}"`);
  assert.equal(furnish(run).verdict.outcome, "green");
  const message = git(run.repo, ["log", "-1", "--format=%B", `origin/${BRANCH}`]);
  assert.equal(
    message,
    [
      "Pass E4 case 1: Rooms are furnished, and haulers come in two sizes (#138)",
      "",
      `Recorded again by the build from the new code: ${SAVED}.`,
      `#138 calls for this change: "${WORDS}"`,
      "",
      "Cycle: E4",
    ].join("\n"),
  );
  assert.equal(git(run.repo, ["log", "-1", "--format=%(trailers:key=Cycle,valueonly)", `origin/${BRANCH}`]), "E4");
});

test("Keeps: when no words of the issue call for the saved ship to change, a change to what seed 1234 generates stops the build and is thrown away", (t) => {
  const run = build(t);
  const redHead = red(run, "");
  const { verdict } = furnish(run);
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, new RegExp(`^your change alters what ${SAVED} holds, saved output that the tests compare the code with, and the tester named no words of #138 that call for that`, "u"));
  assert.match(verdict.detail, /The gate saw: node tools\/test\.mjs failed: .*Failed Define_Seed1234_GivesTheSnapshotsRooms/su);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), redHead, "the checkout is back at the red test");
  assert.equal(git(run.repo, ["status", "--porcelain"]), "", "the change and the recorded file are gone");
  assert.equal(readFileSync(join(run.repo, GENERATOR), "utf8"), generator([]));
  assert.equal(at(run.repo, `origin/${BRANCH}`, SAVED), at(run.repo, "main", SAVED), "nothing is pushed");
  const after = saved(run.dir);
  assert.deepEqual([nextTurn(after).role, after.turn.tries.length], ["implement", 1]);
});

test("Keeps: the implementer cannot edit a test or the saved ship, even when the issue calls for the ship to change", (t) => {
  const run = build(t);
  const redHead = red(run, WORDS);
  next(run);
  put(run.repo, GENERATOR, generator(["galley-kit"]));
  put(run.repo, SAVED, `${JSON.stringify({ seed: 1234, quarters: ["bunk", "bunk"], galley: ["galley-kit"] }, null, 2)}\n`);
  put(run.repo, CASE, GALLEY_CASE.replace("galley-kit", "anything"));
  const verdict = check(run, { outcome: "done" });
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, new RegExp(`^the implementer changed the tests, which only the tester may do: ${CASE}, ${SAVED}\\.`, "u"));
  assert.match(verdict.detail, /Leave a saved expected-output file alone too/u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), redHead);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("a failing gate that no saved file explains stays the turn's failure, and a record that cannot run says so", (t) => {
  const run = build(t);
  red(run, WORDS);
  next(run);
  put(run.repo, GENERATOR, `// no galley kit yet\n${generator([])}`);
  const unexplained = check(run, { outcome: "done" });
  assert.equal(unexplained.outcome, "wrong");
  assert.match(unexplained.detail, /^node tools\/test\.mjs failed: .*Failed Generate_Seed1234_PutsAGalleyKitInTheGalley/su);
  assert.doesNotMatch(unexplained.detail, /recorded|record/u);

  const without = { ...PROFILE, record: ["node", ["tools/missing/record.mjs"]] };
  next(run);
  put(run.repo, GENERATOR, generator(["galley-kit"]));
  const unrecorded = check(run, { outcome: "done" }, without);
  assert.equal(unrecorded.outcome, "wrong");
  assert.match(
    unrecorded.detail,
    /Failed Define_Seed1234_GivesTheSnapshotsRooms.*\nThe build could not record the saved files again from the new code, because node tools\/missing\/record\.mjs failed: .*MODULE_NOT_FOUND/su,
  );
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");

  const unnamed = build(t);
  red(unnamed, "");
  next(unnamed);
  put(unnamed.repo, GENERATOR, generator(["galley-kit"]));
  const quiet = check(unnamed, { outcome: "done" }, without);
  assert.equal(quiet.outcome, "wrong");
  assert.match(quiet.detail, /^node tools\/test\.mjs failed: .*Failed Define_Seed1234_GivesTheSnapshotsRooms/su);
  assert.doesNotMatch(quiet.detail, /could not record/u, "with no words named, the build never meant to keep a record");
});

test("the tester's rerecord must be the issue's own words, or the turn is thrown away", (t) => {
  const run = build(t);
  const base = git(run.repo, ["rev-parse", "HEAD"]);
  next(run);
  put(run.repo, CASE, GALLEY_CASE);
  const verdict = check(run, { outcome: "done", retired: "", rerecord: "the generator may change any ship it likes" });
  assert.equal(verdict.outcome, "wrong");
  assert.match(verdict.detail, /^`rerecord` quotes words that #138 does not hold: "the generator may change any ship it likes"\./u);
  assert.equal(git(run.repo, ["rev-parse", "HEAD"]), base);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
  assert.equal(saved(run.dir).examples[0].rerecord, "");
});

test("a frame turn's words let the built change record the saved ship, and its commit closes the example", (t) => {
  const run = build(t);
  next(run);
  const framed = check(run, { outcome: "frame", rerecord: WORDS });
  assert.equal(framed.outcome, "frame", framed.detail);
  next(run);
  put(run.repo, GENERATOR, generator(["galley-kit"]));
  const built = check(run, { outcome: "done" });
  assert.equal(built.outcome, "built", built.detail);
  const message = git(run.repo, ["log", "-1", "--format=%B", `origin/${BRANCH}`]);
  assert.match(message, new RegExp(`\\n\\nRecorded again by the build from the new code: ${SAVED}\\.\\n#138 calls for this change: "${WORDS}"\\n\\nNo test can show E4`, "u"));
  assert.equal(git(run.repo, ["log", "-1", "--format=%(trailers:key=Example,valueonly)", `origin/${BRANCH}`]), "E4");
});

// What `dotnet format` does in the gates: it rewrites a file the implementer
// never touched, here the tester's committed case.
const REFORMAT = [
  'const fs = require("node:fs");',
  `const path = "${CASE}";`,
  'const text = fs.readFileSync(path, "utf8");',
  'fs.writeFileSync(path, `${text.trimEnd()}\n\n`);',
].join(" ");

test("a file the format gate rewrites does not count as changed by the record", (t) => {
  const run = build(t);
  red(run, WORDS);
  next(run);
  put(run.repo, GENERATOR, generator(["galley-kit"]));
  const formatting = { ...PROFILE, format: ["node", ["-e", REFORMAT]] };
  const verdict = check(run, { outcome: "done" }, formatting);
  assert.equal(verdict.outcome, "green", verdict.detail);
  const head = `origin/${BRANCH}`;
  const files = git(run.repo, ["show", "--name-only", "--format=", head]);
  assert.deepEqual(files.split("\n").sort(), [GENERATOR, CASE, SAVED]);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

// The red commit stays off the issue's branch if the stage stops before the
// change that passes it: publishBranch reads this trailer (#111).
test("the red commit carries a Red trailer that keeps it off the branch", (t) => {
  const run = build(t);
  red(run, "");
  const format = "--format=%(trailers:key=Red,valueonly)";
  assert.equal(git(run.repo, ["log", "-1", format]), "E4");
});
