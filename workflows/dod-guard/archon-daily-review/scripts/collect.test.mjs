import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { collectCommand, gather } from "./collect.mjs";
import { commentsRoute, fakeRun, ok, PARK, parkComment } from "./testing/fakes.mjs";
import { readJson, files } from "./run-files.mjs";
import { node, run as makeRun } from "./testing/runs.mjs";

test("gather builds the digest from Archon's runs, the bindings and the parked issues", (t) => {
  const checkout = initRepo(t, "review-checkout-");
  git(checkout, ["remote", "add", "origin", "https://github.com/o/r.git"]);
  const pack = initRepo(t, "review-pack-");
  git(pack, ["remote", "add", "origin", "git@github.com:o/pack.git"]);
  const triggersDir = scratch(t, "review-triggers-");
  writeFileSync(join(triggersDir, "b-build.json"), JSON.stringify({
    binding: {
      bindingId: "b-build",
      capacity: 1,
      overlap: "skip",
      launch: { cwd: checkout, workflowName: "pbi-build-queue", inputs: {} },
    },
    schedule: { intervalSeconds: 1800 },
  }));
  const now = Date.parse("2026-11-25T00:00:00Z");
  const recent = makeRun({
    at: "2026-11-24T12:00:00Z",
    status: "failed",
    nodes: [
      node("pick", { outputPreview: '{"state":"picked","issue":9}' }),
      node("steps.root__act", { state: "failed", error: "boom" }),
    ],
  });
  // A run whose project Archon does not list still has its binding's repository.
  const finished = makeRun({ at: "2026-11-24T13:00:00Z", status: "failed", project: null, inputs: { issue: "12" } });
  const old = makeRun({ at: "2026-11-20T12:00:00Z" });
  const self = makeRun({ workflow: "daily-review", status: "running", at: "2026-11-24T23:59:00Z" });
  const parked = { ...parkComment, body: PARK("waits on PR #4", "PR #4 merges") };
  const gh = fakeRun([
    ["archon workflow runs --all --json --verbose --open", ok({ runs: [recent, finished] })],
    ["archon workflow runs --all --json --verbose", ok({ runs: [self, recent, finished, old] })],
    ["archon workflow list --json", ok({ workflows: [{ name: "pbi-build-queue" }] })],
    ["archon project list --json", ok({ projects: [{ id: "p-or", kind: "repo", key: "o/r", default_cwd: checkout }] })],
    ["gh api repos/o/r/issues/9", ok({ state: "open", title: "nine" })],
    ["gh api repos/o/r/issues/12", ok({ state: "closed", title: "twelve" })],
    [
      "gh api repos/o/r/issues/4",
      ok({ state: "closed", title: "four", pull_request: { merged_at: "2026-11-24T00:00:00Z" } }),
    ],
    ["gh search issues --repo o/r", ok([{ number: 9, title: "nine" }])],
    commentsRoute([parked]),
  ]);
  const digest = gather({ run: gh.fn, git: runGit, triggersDir, packDir: pack, now, hours: 24, self: self.id });
  assert.deepEqual(digest.writable, ["o/r", "o/pack"]);
  assert.equal(digest.window.complete, true);
  assert.deepEqual(digest.parkRead, { complete: true, repositoriesRead: 1, repositoriesTotal: 1, parksRead: 1 });
  assert.deepEqual(digest.collectionRead, { complete: true, parts: [] });
  assert.deepEqual(
    digest.workflows.map(({ workflow, runs }) => [workflow, runs]),
    [["pbi-build-queue", 2]],
  );
  assert.equal(digest.failures[0].issue, 9);
  assert.equal(digest.failures[0].project, "o/r");
  assert.equal(digest.open[0].stale, null);
  assert.equal(digest.open[0].issueState.state, "open");
  assert.equal(digest.open[1].project, "o/r");
  assert.deepEqual(digest.open[1].stale, { kind: "issue-closed", reason: "its issue #12 is closed" });
  assert.equal(digest.open[0].worktree.kind, "none");
  assert.equal(digest.failureGroups[0].runs.length, 1);
  assert.equal(digest.bindings[0].repository, "o/r");
  assert.deepEqual(digest.parks[0].references, [{
    repository: "o/r",
    number: 4,
    kind: "pull request",
    state: "closed",
    merged: true,
    title: "four",
  }]);
});
