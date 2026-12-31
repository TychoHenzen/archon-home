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
  writeFileSync(
    join(triggersDir, "b-build.json"),
    JSON.stringify({ binding: { bindingId: "b-build", capacity: 1, overlap: "skip", launch: { cwd: checkout, workflowName: "pbi-build-queue", inputs: {} } }, schedule: { intervalSeconds: 1800 } }),
  );
  const now = Date.parse("2026-11-25T00:00:00Z");
  const recent = makeRun({ at: "2026-11-24T12:00:00Z", status: "failed", nodes: [node("pick", { outputPreview: '{"state":"picked","issue":9}' }), node("steps.root__act", { state: "failed", error: "boom" })] });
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
    ["gh api repos/o/r/issues/4", ok({ state: "closed", title: "four", pull_request: { merged_at: "2026-11-24T00:00:00Z" } })],
    ["gh search issues --repo o/r", ok([{ number: 9, title: "nine" }])],
    commentsRoute([parked]),
  ]);
  const digest = gather({ run: gh.fn, git: runGit, triggersDir, packDir: pack, now, hours: 24, self: self.id });
  assert.deepEqual(digest.writable, ["o/r", "o/pack"]);
  assert.equal(digest.window.complete, true);
  assert.deepEqual(digest.parkRead, { complete: true, repositoriesRead: 1, repositoriesTotal: 1, parksRead: 1 });
  assert.deepEqual(digest.collectionRead, { complete: true });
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
  assert.deepEqual(digest.parks[0].references, [{ number: 4, kind: "pull request", state: "closed", merged: true, title: "four" }]);
});

test("the scheduled collect path writes a partial digest when its run listing times out", (t) => {
  const dir = scratch(t, "review-collect-timeout-");
  const original = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "daily-review-test";
  t.after(() => {
    if (original === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = original;
  });
  let listingTimeout;
  const run = (command, args, options) => {
    if (command === "archon" && args[1] === "status") return ok({ runs: [] });
    if (command === "archon" && args[1] === "runs") {
      listingTimeout = options.timeout;
      return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
    }
    assert.fail(`unexpected ${command} ${args.join(" ")}`);
  };

  const result = JSON.parse(collectCommand({ dir }, { run, triggersDir: scratch(t), packDir: dir }));
  const digest = readJson(files.digest(dir));

  assert.ok(listingTimeout > 0 && listingTimeout <= 8 * 60 * 1000);
  assert.equal(result.state, "ready");
  assert.equal(digest.window.complete, false);
  assert.equal(digest.window.runsRead, 0);
  assert.equal(digest.openRead.complete, false);
  assert.equal(digest.parkRead.complete, false);
  assert.equal(digest.collectionRead.complete, false);
});

test("the scheduled collect path keeps collected parks and marks the park read incomplete", (t) => {
  const checkout = initRepo(t, "review-park-timeout-checkout-");
  git(checkout, ["remote", "add", "origin", "https://github.com/o/r.git"]);
  const dir = scratch(t, "review-park-timeout-");
  const triggersDir = scratch(t, "review-park-timeout-triggers-");
  writeFileSync(join(triggersDir, "b-build.json"), JSON.stringify({
    binding: { bindingId: "b-build", capacity: 1, overlap: "skip", launch: { cwd: checkout, workflowName: "pbi-build-queue", inputs: {} } },
    schedule: { intervalSeconds: 1800 },
  }));
  const original = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "daily-review-test";
  t.after(() => {
    if (original === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = original;
  });
  const listedRun = makeRun({ at: "2026-11-24T12:00:00Z" });
  const park = { ...parkComment, body: PARK("waiting on #4", "#4 merges") };
  const run = (command, args, options) => {
    const text = `${command} ${args.join(" ")}`;
    if (text.startsWith("archon workflow status")) return ok({ runs: [] });
    if (text.includes("workflow runs --all --json --verbose --open")) return ok({ runs: [] });
    if (text.includes("workflow runs --all --json --verbose")) return ok({ runs: [listedRun] });
    if (text.startsWith("archon workflow list")) return ok({ workflows: [{ name: "pbi-build-queue" }] });
    if (text.startsWith("archon project list")) return ok({ projects: [{ id: "p-or", kind: "repo", key: "o/r", default_cwd: checkout }] });
    if (text.startsWith("gh search issues")) return ok([{ number: 9, title: "nine" }]);
    if (text.includes("/issues/9/comments")) return ok([[park]]);
    if (text.includes("/issues/4")) return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
    assert.fail(`unexpected ${text}; timeout ${options.timeout}`);
  };

  collectCommand({ dir }, { run, git: runGit, triggersDir, packDir: dir, now: Date.parse("2026-11-25T00:00:00Z"), tasks: () => null });
  const digest = readJson(files.digest(dir));

  assert.equal(digest.parks.length, 1);
  assert.equal(digest.parks[0].issue, 9);
  assert.equal(digest.parks[0].referencesComplete, false);
  assert.deepEqual(digest.parkRead, { complete: false, repositoriesRead: 0, repositoriesTotal: 1, parksRead: 1 });
});

test("the scheduled collect path keeps completed open-run evidence before a lookup timeout", (t) => {
  const dir = scratch(t, "review-open-timeout-");
  const triggersDir = scratch(t, "review-open-timeout-triggers-");
  const original = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "daily-review-test";
  t.after(() => {
    if (original === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = original;
  });
  const recent = makeRun({ at: "2026-11-24T12:00:00Z" });
  const open = [
    makeRun({ status: "failed", project: "p-or", inputs: { issue: "9" } }),
    makeRun({ status: "failed", project: "p-or", inputs: { issue: "10" } }),
  ];
  let issueReads = 0;
  const run = (command, args) => {
    const text = `${command} ${args.join(" ")}`;
    if (text.startsWith("archon workflow status")) return ok({ runs: [] });
    if (text.includes("workflow runs --all --json --verbose --open")) return ok({ runs: open });
    if (text.includes("workflow runs --all --json --verbose")) return ok({ runs: [recent] });
    if (text.startsWith("archon workflow list")) return ok({ workflows: [{ name: "pbi-build-queue" }] });
    if (text.startsWith("archon project list")) return ok({ projects: [{ id: "p-or", kind: "repo", key: "o/r" }] });
    if (text.startsWith("gh api repos/o/r/issues/")) {
      issueReads += 1;
      if (issueReads === 2) return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
      return ok({ state: "open", title: "issue" });
    }
    assert.fail(`unexpected ${text}`);
  };

  collectCommand({ dir }, { run, triggersDir, packDir: dir, now: Date.parse("2026-11-25T00:00:00Z"), tasks: () => null });
  const digest = readJson(files.digest(dir));

  assert.equal(digest.open.length, 1);
  assert.deepEqual(digest.openRead, { complete: false, runsRead: 1 });
});
