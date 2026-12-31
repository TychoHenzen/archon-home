import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { isCheckError, REPEATED } from "./checks.mjs";
import { cleanup, exitCode } from "./cleanup.mjs";

const REPO = "C:\\fixture repo\\dod-guard";
const errorOf = (repo) => `Command failed: git -C ${repo} ls-remote --quiet -- origin\ntimed out after 10000 ms`;
const entries = (repo, count) => Array.from({ length: count }, (_, i) => ({
  branch: `archon/task-${i}`, error: errorOf(repo),
}));

function mergedProject(errors) {
  return { kind: "swept", result: {
    removed: [], skipped: [], errors: errors.map(({ branch, error }) => ({ branchName: branch, error })),
  } };
}

function staleProject(errors) {
  return {
    worktrees: errors.map(({ branch, error }) => ({ branchName: branch, outcome: "failed", reason: error })),
    unknownPlatform: [], containers: { errors: [] },
  };
}

function provider(errors, merged = []) {
  const calls = [];
  const archon = (args) => {
    calls.push(args);
    const isMerged = args.includes("--merged");
    const source = isMerged ? merged : errors;
    const projects = [isMerged ? mergedProject(source) : staleProject(source)];
    return { status: 1, stdout: JSON.stringify({ ok: true, projects, totals: { failed: source.length } }), stderr: "" };
  };
  return { calls, archon };
}
function readOnly(calls, result) {
  return (cwd, args, options) => {
    assert.equal(cwd, undefined);
    assert.deepEqual(args.slice(2), ["ls-remote", "--quiet", "--", "origin"]);
    assert.deepEqual(options, { timeout: 10000, attempts: 1 });
    calls.push(args[1]);
    return result;
  };
}

test("remote check timeout uses one bounded read per repo across both passes, never retries cleanup", (t) => {
  const history = join(scratch(t, "remote-check-"), "history.json");
  const stale = entries(REPO, 5);
  const other = entries("C:\\other repo", 1);
  const merged = [{ branch: "archon/merge", error: errorOf(REPO) }];
  const calls = [];
  const git = readOnly(calls, { status: 0, stdout: "private remote refs", stderr: "" });
  const run = () => {
    const p = provider([...stale, ...other], merged);
    const report = cleanup({ archon: p.archon, git, history });
    assert.equal(p.calls.length, 2);
    return report;
  };
  const first = run();
  assert.deepEqual(calls, [REPO, "C:\\other repo"]);
  assert.equal(first.stale.unchecked.length, 6);
  assert.equal(first.merged.unchecked.length, 1);
  assert.equal(exitCode(first), 0);
  const expected = stale.map((entry) => ({ ...entry,
    git: `git lists the refs of origin in ${REPO} now; cleanup eligibility was not checked`,
  }));
  assert.deepEqual(first.stale.unchecked.slice(0, 5), expected);
  assert.ok(!JSON.stringify(first).includes("private remote refs"));
  assert.deepEqual(first.stale.cleaned, []);
  assert.deepEqual(first.stale.deinitialized, []);
  const repeat = run();
  assert.deepEqual(calls, [REPO, "C:\\other repo", REPO, "C:\\other repo"]);
  assert.equal(exitCode(repeat), 1);
  assert.deepEqual(repeat.stale.failed.slice(0, 5), expected.map((entry) => ({ ...entry, note: REPEATED })));
  assert.deepEqual(repeat.stale.unchecked, []);
  assert.deepEqual(repeat.stale.cleaned, []);
});

test("a failed diagnostic read preserves the original and actual failure; no cleanup or mutation", () => {
  const p = provider(entries(REPO, 5));
  const calls = [];
  const git = readOnly(calls, { status: 128, stdout: "", stderr: "fatal: authentication failed" });
  const report = cleanup({ archon: p.archon, git });
  assert.deepEqual(calls, [REPO]);
  assert.equal(p.calls.length, 2);
  assert.ok(report.stale.unchecked.every(({ error, git: answer }) =>
    error === errorOf(REPO) && answer.includes("fatal: authentication failed")));
  assert.deepEqual(report.stale.cleaned, []);
  assert.deepEqual(report.stale.deinitialized, []);
});

test("auth errors, unknown remote reads and mutation errors remain hard failures without a read", () => {
  const invalid = [
    errorOf(REPO).replace("timed out after 10000 ms", "fatal: authentication failed"),
    errorOf(REPO).replace("-- origin", "-- upstream"),
    errorOf(REPO).replace("ls-remote --quiet -- origin", "worktree remove C:/checkout"),
    errorOf(REPO).replace("10000", "20000"),
  ];
  const p = provider(invalid.map((error, i) => ({ branch: `task-${i}`, error })));
  assert.ok(invalid.every((error) => !isCheckError(error)));
  const report = cleanup({ archon: p.archon, git: () => assert.fail("unexpected read") });
  assert.equal(exitCode(report), 1);
  assert.equal(report.stale.failed.length, 4);
  assert.deepEqual(report.stale.unchecked, []);
});
