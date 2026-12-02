import assert from "node:assert/strict";
import { test } from "node:test";
import { complete } from "./complete.mjs";

const HEAD = "a".repeat(40);
const SYNCED = "b".repeat(40);
const inputs = { repository: "o/r", pr: "70" };

// A fake process runner: each call takes the next scripted answer and records
// the script name and its arguments.
function runner(answers) {
  const calls = [];
  const run = (_file, [script, ...args]) => {
    calls.push([script.split(/[\\/]/u).at(-1), ...args]);
    const next = answers.shift();
    assert.ok(next, `no answer scripted for ${script}`);
    return { status: next.status, stdout: JSON.stringify(next.json ?? {}), stderr: next.stderr ?? "", timedOut: next.timedOut ?? false };
  };
  return { run, calls };
}

const ordinary = { status: 0, json: { outcome: "ordinary" } };
const merged = { status: 0, json: { mergeCommitSha: "c".repeat(40) } };
const stop = (code, message, recovery = "") => ({ status: 1, json: { ok: false, code, message, recovery } });

test("an ordinary ticket is merged by the helper at the verified head, with no session", () => {
  const { run, calls } = runner([ordinary, merged]);
  const result = complete({ ...inputs, head: HEAD, run });
  assert.deepEqual(result, {
    route: "merged",
    outcome: "advanced",
    blocked: "",
    unblocks_when: "",
    summary: "complete-pr merged #70 as ccccccc.",
  });
  assert.deepEqual(calls, [
    ["ordinary-proof.mjs", "--repository=o/r", "--pull=70", `--head-sha=${HEAD}`],
    ["complete-pr.mjs", "o/r", "70", "--pushed-head", HEAD, "--ordinary"],
  ]);
});

test("a structured or refused ticket goes on to the session, and nothing merges", () => {
  for (const proof of [
    { status: 3, json: { outcome: "structured", markers: ["requirements"] } },
    { status: 1, json: { outcome: "refused", reasons: ["criterion 2 is unchecked"] } },
  ]) {
    const { run, calls } = runner([proof, { status: 0, json: { result: "finished" } }]);
    const result = complete({ ...inputs, head: HEAD, run });
    assert.equal(result.route, "session");
    assert.match(result.summary, /requirements|criterion 2 is unchecked/u);
    assert.equal(calls.length, 2);
  }
});

// The session's first job is the wait for the required checks; the stage
// waits first, with no model turns, and the session runs however it ended.
test("the stage waits for the required checks at the head before the session", () => {
  const structured = { status: 3, json: { outcome: "structured", markers: ["requirements"] } };
  const { run, calls } = runner([structured, { status: 0, json: { result: "finished" } }]);
  const result = complete({ ...inputs, head: HEAD, run });
  assert.deepEqual(calls[1], ["wait-required-checks.mjs", "--repo=o/r", `--head-sha=${HEAD}`, "--queue-limit-minutes=30"]);
  assert.match(result.summary, /required checks at aaaaaaa ended finished\./u);
  for (const ended of [
    { status: 1, json: { result: "stuck_in_queue", runId: 9 } },
    { status: 2, stderr: "gh: HTTP 502" },
    { status: null, json: {} },
  ]) {
    const again = runner([structured, ended]);
    const waited = complete({ ...inputs, head: HEAD, run: again.run });
    assert.equal(waited.route, "session");
    assert.equal(waited.outcome, "advanced");
    assert.match(waited.summary, /stuck_in_queue|HTTP 502|no result/u);
  }
  const killed = runner([structured, { status: null, timedOut: true, stderr: "Error: spawnSync node ETIMEDOUT" }]);
  const timedOut = complete({ ...inputs, head: HEAD, run: killed.run });
  assert.equal(timedOut.route, "session");
  assert.match(timedOut.summary, /stopped after 40 minutes with no result\./u);
});

// The helper syncs a branch behind its base once and stops; the new head has
// no proof yet. The stage proves it again and merges at that head.
test("a branch the helper synced is proved and merged again once, at the synced head", () => {
  const synced = stop("branch_synced", `The branch moved from ${HEAD} to the verified sync head ${SYNCED}; nothing was merged.`);
  const { run, calls } = runner([ordinary, synced, ordinary, merged]);
  assert.equal(complete({ ...inputs, head: HEAD, run }).outcome, "advanced");
  assert.deepEqual(calls.slice(2), [
    ["ordinary-proof.mjs", "--repository=o/r", "--pull=70", `--head-sha=${SYNCED}`],
    ["complete-pr.mjs", "o/r", "70", "--pushed-head", SYNCED, "--ordinary"],
  ]);
});

// A conflict or a failed check is another stage's work: the next route reads
// GitHub and sends the root there, so neither is a stop for the resolver.
test("a merge conflict or a failed required check advances to the stage that owns it", () => {
  for (const code of ["merge_conflict", "required_check_failed"]) {
    const { run } = runner([ordinary, stop(code, "the head cannot merge")]);
    const result = complete({ ...inputs, head: HEAD, run });
    assert.equal(result.outcome, "advanced", code);
    assert.equal(result.summary, `${code}: the head cannot merge`);
  }
});

test("any other stop blocks with the helper's code and recovery", () => {
  const { run } = runner([ordinary, stop("merge_timeout", "checks did not finish", "Rerun when the checks finish.")]);
  assert.deepEqual(complete({ ...inputs, head: HEAD, run }), {
    route: "merged",
    outcome: "blocked",
    blocked: "complete-pr stopped on #70 with merge_timeout: checks did not finish",
    unblocks_when: "Rerun when the checks finish.",
    summary: "merge_timeout: checks did not finish",
  });
});

test("a proof that cannot read GitHub blocks without merging", () => {
  const { run, calls } = runner([{ status: 2, stderr: "gh: rate limited" }]);
  const result = complete({ ...inputs, head: HEAD, run });
  assert.equal(result.outcome, "blocked");
  assert.match(result.blocked, /could not read #70: gh: rate limited/u);
  assert.equal(calls.length, 1);
});

test("inputs that could read as an option or a path are refused before any process runs", () => {
  const { run, calls } = runner([]);
  for (const bad of [
    { ...inputs, head: "--force" },
    { ...inputs, pr: "-1", head: HEAD },
    { repository: "../x", pr: "70", head: HEAD },
  ]) {
    assert.throws(() => complete({ ...bad, run }), /complete needs owner\/name/u);
  }
  assert.equal(calls.length, 0);
});
