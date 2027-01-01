import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions } from "./apply.mjs";
import {
  commentsRoute, decisionsOf, digestOf, fakeRun, ok, OPEN_ID,
  parkComment, unpark,
} from "./testing/fakes.mjs";

test("an unpark lands only when its condition holds live, and a refused one writes nothing", () => {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  const merged = fakeRun([commentsRoute([parkComment]), ["gh api repos/o/r/pulls/4", ok({ merged: true })]]);
  const done = applyDecisions({ run: merged.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "merged", repository: "o/r", number: 4 })]) });
  assert.equal(done.applied.length, 1);
  assert.deepEqual(parked, [{ action: "unpark", repository: "o/r", issue: 9 }]);

  const open = fakeRun([commentsRoute([parkComment]), ["gh api repos/o/r/pulls/4", ok({ merged: false })]]);
  const refused = applyDecisions({ run: open.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "merged", repository: "o/r", number: 4 })]) });
  assert.match(refused.refused[0].reason, /not merged/u);
  assert.equal(parked.length, 1);

  const unreadable = fakeRun([commentsRoute([parkComment]), ["gh api repos/o/r/pulls/4", { status: 1, stdout: "", stderr: "not found" }]]);
  const unknown = applyDecisions({ run: unreadable.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "merged", repository: "o/r", number: 4 })]) });
  assert.match(unknown.refused[0].reason, /could not be read/u);
  assert.equal(parked.length, 1);

  const second = { ...parkComment, id: 2 };
  const twice = fakeRun([commentsRoute([parkComment, second])]);
  const both = applyDecisions({ run: twice.fn, git: runGit, park, digest: digestOf(), decisions: decisionsOf([unpark({ type: "closed", repository: "o/r", number: 4 })]) });
  assert.match(both.refused[0].reason, /2 parks/u);
  assert.equal(parked.length, 1);
});

test("an answered unpark needs a later reply from the owner that is not a workflow record", () => {
  const park = () => ({ ok: true, problem: null });
  const reply = (body) => ({ id: 3, author_association: "OWNER", created_at: "2026-11-21T00:00:00Z", body });
  const decisions = decisionsOf([unpark({ type: "answered", comment: 3 })]);
  const record = fakeRun([commentsRoute([parkComment, reply("## Refinement\n\n<!-- dod-guard-refinement -->")])]);
  assert.match(applyDecisions({ run: record.fn, git: runGit, park, digest: digestOf(), decisions }).refused[0].reason, /workflow record/u);
  const human = fakeRun([commentsRoute([parkComment, reply("Q1: A, Q2: B")])]);
  assert.equal(applyDecisions({ run: human.fn, git: runGit, park, digest: digestOf(), decisions }).applied.length, 1);
});

function worktreeRepo(t) {
  const repo = initRepo(t, "review-");
  writeFileSync(join(repo, "a.txt"), "a\n");
  commitAll(repo);
  const remote = scratch(t, "review-remote-");
  git(remote, ["init", "-q", "--bare"]);
  git(repo, ["remote", "add", "origin", remote]);
  git(repo, ["push", "-q", "origin", "HEAD"]);
  const path = join(scratch(t, "review-wt-"), "wt");
  git(repo, ["worktree", "add", "-q", "-b", "task", path]);
  return { repo, path };
}

test("an abandon needs a stale run whose worktree loses nothing", (t) => {
  const { repo, path } = worktreeRepo(t);
  const triggersDir = scratch(t, "review-triggers-");
  const entry = (stale) => ({ id: OPEN_ID, workflow: "pbi-build-queue", binding: "b-gone", project: "o/r", issue: null, stale });
  const decisions = decisionsOf([{ kind: "abandon", run: OPEN_ID, reason: "r" }]);
  const archon = (workingPath, metadata = {}) =>
    fakeRun([
      [`archon workflow get ${OPEN_ID} --json`, ok({ status: "failed", working_path: workingPath, metadata })],
      ["archon version", ok("Archon CLI v0.20.2\n")],
      [`archon workflow abandon --run ${OPEN_ID} --json`, ok({ ok: true, runs: [{ runId: OPEN_ID, cancelled: true, releasedWorktrees: [{ path: "/w/x", branch: "archon/x" }], cleanupWarnings: ["w1"] }] })],
    ]);

  // A main checkout: Archon keeps it unless the run claims to own it.
  const owned = { owned_worktree: { envId: "e", creationId: "c" } };
  const claimed = archon(repo, owned);
  const onCheckout = applyDecisions({ run: claimed.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry({ kind: "superseded", reason: "s" })] }), decisions });
  assert.match(onCheckout.refused[0].reason, /points at a main checkout/u);
  assert.ok(!claimed.calls.some((call) => call.includes("abandon")));
  const unclaimed = archon(repo);
  assert.equal(applyDecisions({ run: unclaimed.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry({ kind: "superseded", reason: "s" })] }), decisions }).applied.length, 1);

  const live = archon(path);
  const kept = applyDecisions({ run: live.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(null)] }), decisions });
  assert.match(kept.refused[0].reason, /may be the run to resume/u);

  const stale = { kind: "binding-removed", reason: "gone" };
  writeFileSync(join(path, "work.txt"), "unsaved\n");
  const dirty = archon(path);
  const held = applyDecisions({ run: dirty.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(stale)] }), decisions });
  assert.match(held.refused[0].reason, /worktree must stay: uncommitted changes/u);
  assert.ok(!dirty.calls.some((call) => call.includes("abandon")));

  commitAll(path, "unpushed work");
  const unpushed = archon(path);
  const local = applyDecisions({ run: unpushed.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(stale)] }), decisions });
  assert.match(local.refused[0].reason, /worktree must stay: its branch has 1 commit\(s\) on no remote/u);

  mkdirSync(triggersDir, { recursive: true });
  writeFileSync(join(triggersDir, "b-gone.json"), JSON.stringify({ binding: { bindingId: "b-gone" } }));
  const back = archon(path);
  assert.match(applyDecisions({ run: back.fn, git: runGit, triggersDir, digest: digestOf({ open: [entry(stale)] }), decisions }).refused[0].reason, /no longer holds/u);

  const gone = archon(join(path, "missing"));
  const freed = applyDecisions({ run: gone.fn, git: runGit, triggersDir: scratch(t), digest: digestOf({ open: [entry(stale)] }), decisions });
  assert.equal(freed.applied.length, 1);
  assert.ok(gone.calls.includes(`archon workflow abandon --run ${OPEN_ID} --json`));
  // What Archon removed is on record in the report.
  assert.deepEqual(freed.applied[0].removed, [{ path: "/w/x", branch: "archon/x" }]);
  assert.deepEqual(freed.applied[0].warnings, ["w1"]);
});

test("a file action files once per key, and the write limit holds", () => {
  const action = (key) => ({ kind: "file", repository: "o/pack", key, title: `Fix ${key}`, idea: "i", context: "c", questions: ["(Low) q"], reason: "r" });
  const bodies = [];
  const file = (_run, { body }) => {
    bodies.push(body);
    return 40 + bodies.length;
  };
  const listing = ok([{ number: 7, state: "OPEN", body: "x\n<!-- daily-review settle-skip -->" }]);
  const gh = fakeRun([["gh issue list --repo o/pack", listing]]);
  const result = applyDecisions({
    run: gh.fn,
    git: runGit,
    file,
    digest: digestOf({ limit: 1 }),
    decisions: decisionsOf([action("settle-skip"), action("idle-merge-fires"), action("third-one")]),
    runId: "run-1",
  });
  assert.deepEqual(
    result.applied.map(({ key, issue, existing }) => [key, issue, Boolean(existing)]),
    [
      ["settle-skip", 7, true],
      ["idle-merge-fires", 41, false],
    ],
  );
  assert.match(result.refused[0].reason, /limit of 1/u);
  assert.match(bodies[0], /<!-- daily-review idle-merge-fires -->/u);
  assert.match(bodies[0], /## Open questions/u);
  assert.equal(gh.calls.length, 1);
});

