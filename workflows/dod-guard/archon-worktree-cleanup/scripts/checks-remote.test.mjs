import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { isCheckError, REPEATED } from "./checks.mjs";
import { cleanup, exitCode } from "./cleanup.mjs";

import { REPO, entries, errorOf, provider, readOnly } from "./testing/remote-check.mjs";

const archived = JSON.parse(readFileSync(new URL("../fixtures/archived-remote-timeout.json", import.meta.url), "utf8"));

test("replays the archived stale remote-ref timeout", (t) => {
  const history = join(scratch(t, "archived-remote-timeout-"), "history.json");
  const calls = [];
  const git = readOnly(calls, { status: 0, stdout: "private remote refs", stderr: "" });
  const run = () => {
    const archonCalls = [];
    const archon = (args) => {
      archonCalls.push(args);
      if (args.includes("--merged")) {
        return { status: 0, stdout: JSON.stringify({ ok: true, projects: [{ kind: "swept", result: {
          removed: [], skipped: [], errors: [],
        } }], totals: { failed: 0 } }), stderr: "" };
      }
      return { status: 1, stdout: JSON.stringify(archived.provider), stderr: "" };
    };
    const report = cleanup({ archon, git, history });
    assert.equal(archonCalls.length, 2);
    return report;
  };

  const first = run();
  const expectedSkipped = archived.expected.skipped;
  const expectedUnchecked = archived.expected.failed.map(({ branch, error }) => ({
    branch,
    error,
    git: `git lists the refs of origin in C:\\fixture\\repository now; cleanup eligibility was not checked`,
  }));
  assert.deepEqual(calls, ["C:\\fixture\\repository"]);
  assert.deepEqual(first.stale.skipped, expectedSkipped);
  assert.deepEqual(first.stale.unchecked, expectedUnchecked);
  assert.deepEqual(first.stale.failed, []);
  assert.equal(first.stale.cleaned.length, 0);
  assert.equal(first.stale.deinitialized.length, 0);
  assert.equal(exitCode(first), 0);
  assert.ok(!JSON.stringify(first).includes("private remote refs"));

  const repeat = run();
  assert.deepEqual(calls, ["C:\\fixture\\repository", "C:\\fixture\\repository"]);
  assert.deepEqual(repeat.stale.skipped, expectedSkipped);
  assert.deepEqual(repeat.stale.failed, expectedUnchecked.map((entry) => ({ ...entry, note: REPEATED })));
  assert.deepEqual(repeat.stale.unchecked, []);
  assert.equal(repeat.stale.cleaned.length, 0);
  assert.equal(repeat.stale.deinitialized.length, 0);
  assert.equal(exitCode(repeat), 1);
});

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
