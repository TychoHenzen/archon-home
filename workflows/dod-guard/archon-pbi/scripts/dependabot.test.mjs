import assert from "node:assert/strict";
import { test } from "node:test";
import { choose, mergeDependabot, notReady } from "./dependabot.mjs";

const HEAD = "a".repeat(40);
const SYNCED = "b".repeat(40);
const passed = { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" };
const failed = { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" };
const running = { __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: "" };
const status = (state) => ({ __typename: "StatusContext", context: "guard", state });

function pull(number, createdAt, more = {}) {
  return {
    number,
    title: `Bump thing ${number}`,
    headRefOid: HEAD,
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    statusCheckRollup: [passed, status("SUCCESS")],
    createdAt,
    ...more,
  };
}

// A fake process runner: the gh listing answers with `pulls`, and each
// complete-pr call takes the next scripted answer. It records every call.
function runner(pulls, answers = []) {
  const calls = [];
  const run = (file, args) => {
    if (file === "gh") {
      calls.push(["gh", ...args.slice(0, 5)]);
      return { status: 0, stdout: JSON.stringify(pulls), stderr: "", timedOut: false };
    }
    const [script, ...rest] = args;
    calls.push([script.split(/[\\/]/u).at(-1), ...rest]);
    const next = answers.shift();
    assert.ok(next, "no complete-pr answer scripted");
    return { status: next.status, stdout: JSON.stringify(next.json ?? {}), stderr: "", timedOut: false };
  };
  return { run, calls };
}

const merged = { status: 0, json: { mergeCommitSha: "c".repeat(40) } };
const stop = (code, message) => ({ status: 1, json: { ok: false, code, message } });

test("a pull request merges only once every check, run or status, has passed", () => {
  assert.equal(notReady(pull(1, "2026-12-01")), "");
  assert.equal(notReady(pull(1, "2026-12-01", { statusCheckRollup: [passed, running] })), "its checks are still running");
  assert.equal(notReady(pull(1, "2026-12-01", { statusCheckRollup: [status("PENDING")] })), "its checks are still running");
  assert.equal(notReady(pull(1, "2026-12-01", { statusCheckRollup: [passed, failed] })), "its checks failed: lint");
  assert.equal(notReady(pull(1, "2026-12-01", { statusCheckRollup: [] })), "no check has reported on it yet");
  assert.equal(notReady(pull(1, "2026-12-01", { isDraft: true })), "it is a draft");
  assert.match(notReady(pull(1, "2026-12-01", { mergeable: "CONFLICTING" })), /conflicts/u);
});

test("the oldest ready pull request is chosen, and each older one says why it waited", () => {
  const red = pull(3, "2026-12-01", { statusCheckRollup: [failed] });
  const newer = pull(9, "2026-12-09");
  const older = pull(5, "2026-12-05");
  const { pull: chosen, skipped } = choose([newer, red, older]);
  assert.equal(chosen.number, 5);
  assert.deepEqual(skipped, [{ pull: 3, why: "its checks failed: lint" }]);
});

test("the chosen pull request is merged by complete-pr at its head, with no linked issue", () => {
  const { run, calls } = runner([pull(161, "2026-12-07")], [merged]);
  const result = mergeDependabot({ repository: "o/r", run });
  assert.deepEqual(result, { outcome: "merged", pull: 161, reason: "merged #161 (Bump thing 161) as ccccccc", skipped: [] });
  assert.deepEqual(calls, [
    ["gh", "pr", "list", "-R", "o/r", "--author"],
    ["complete-pr.mjs", "o/r", "161", "--pushed-head", HEAD, "--no-linked-issue"],
  ]);
});

test("a branch behind its base is synced by complete-pr and then merged at the synced head", () => {
  const synced = stop("branch_synced", `Synced the branch; verified sync head ${SYNCED} has no checks yet.`);
  const { run, calls } = runner([pull(161, "2026-12-07")], [synced, merged]);
  assert.equal(mergeDependabot({ repository: "o/r", run }).outcome, "merged");
  assert.deepEqual(calls.at(-1), ["complete-pr.mjs", "o/r", "161", "--pushed-head", SYNCED, "--no-linked-issue"]);
});

test("a complete-pr stop is reported, not thrown, and leaves a comment naming the head it stopped at", () => {
  const bodies = [];
  const { run: inner, calls } = runner([pull(161, "2026-12-07")], [stop("merge_timeout", "did not merge in time")]);
  const run = (file, args, options) => {
    if (args[1] === "comment") bodies.push(args.at(-1));
    return inner(file, args, options);
  };
  const result = mergeDependabot({ repository: "o/r", run });
  assert.equal(result.outcome, "stopped");
  assert.equal(result.reason, "complete-pr stopped on #161 (Bump thing 161) with merge_timeout: did not merge in time");
  assert.deepEqual(calls.at(-1), ["gh", "pr", "comment", "161", "-R", "o/r"]);
  assert.match(bodies[0], new RegExp(`^<!-- archon-dependabot-stop ${HEAD} -->\\n`, "u"));
  assert.match(bodies[0], /complete-pr ended with merge_timeout: did not merge in time/u);
});

test("a pull request stopped on at its current head is passed over until the head changes", () => {
  const comments = [{ body: `<!-- archon-dependabot-stop ${HEAD} -->\nThe merge queue stopped.` }];
  assert.equal(notReady(pull(1, "2026-12-01", { comments })), "complete-pr stopped on its current head, as its comment says");
  assert.equal(notReady(pull(1, "2026-12-01", { comments, headRefOid: SYNCED })), "");
  const { pull: chosen, skipped } = choose([pull(1, "2026-12-01", { comments }), pull(2, "2026-12-02")]);
  assert.equal(chosen.number, 2);
  assert.equal(skipped[0].pull, 1);
});

test("a stop comment that cannot be posted is named in the reason", () => {
  const { run: inner } = runner([pull(161, "2026-12-07")], [stop("merge_timeout", "slow")]);
  const run = (file, args, options) =>
    args[1] === "comment" ? { status: 1, stdout: "", stderr: "HTTP 403", timedOut: false } : inner(file, args, options);
  assert.match(mergeDependabot({ repository: "o/r", run }).reason, /The stop comment could not be posted: HTTP 403$/u);
});

test("a pick-only run names the pull request it would merge and runs no merge", () => {
  const { run, calls } = runner([pull(161, "2026-12-07")]);
  const result = mergeDependabot({ repository: "o/r", pickOnly: "true", run });
  assert.deepEqual(result, { outcome: "preview", pull: 161, reason: "would merge #161 (Bump thing 161)", skipped: [] });
  assert.equal(calls.length, 1);
});

test("with nothing ready the output says so, and never reads as a queue pick to daily-review", () => {
  const none = mergeDependabot({ repository: "o/r", run: runner([]).run });
  assert.deepEqual(none, { outcome: "none", pull: null, reason: "dependabot has no open pull request", skipped: [] });
  const red = mergeDependabot({ repository: "o/r", run: runner([pull(3, "2026-12-01", { statusCheckRollup: [failed] })]).run });
  assert.equal(red.reason, "no dependabot pull request can merge now");
  for (const key of ["state", "issue", "roots"]) {
    assert.equal(key in red, false, key);
  }
});

test("a listing gh cannot give fails the node with gh's reason", () => {
  const run = () => ({ status: 1, stdout: "", stderr: "HTTP 502", timedOut: false });
  assert.throws(() => mergeDependabot({ repository: "o/r", run }), /could not list dependabot's pull requests in o\/r: HTTP 502/u);
});
