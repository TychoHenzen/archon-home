import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { collectCommand } from "./collect.mjs";
import { fakeRun, ok, PARK, parkComment } from "./testing/fakes.mjs";
import { readJson, files } from "./run-files.mjs";
import { run as makeRun } from "./testing/runs.mjs";

test("the scheduled collect path writes a partial digest when its run listing times out", (t) => {
  const dir = scratch(t, "review-collect-timeout-");
  let listingTimeout;
  const run = fakeRun([
    ["archon workflow status --all --json", ok({ runs: [] })],
    ["archon workflow runs --all --json --verbose", {
      status: null,
      stdout: "",
      stderr: "",
      error: { code: "ETIMEDOUT" },
    }],
  ]).fn;
  const wrapped = (command, args, options) => {
    if (command === "archon" && args[1] === "runs") listingTimeout = options.timeout;
    return run(command, args, options);
  };
  const result = withWorkflowId(t, () =>
    JSON.parse(collectCommand({ dir }, { run: wrapped, triggersDir: scratch(t), packDir: dir })),
  );
  const digest = readJson(files.digest(dir));

  assert.ok(listingTimeout > 0 && listingTimeout <= 8 * 60 * 1000);
  assert.equal(result.state, "ready");
  assert.equal(digest.window.complete, false);
  assert.equal(digest.window.runsRead, 0);
  assert.equal(digest.openRead.complete, false);
  assert.equal(digest.parkRead.complete, false);
  assert.equal(digest.collectionRead.complete, false);
  assert.ok(digest.collectionRead.parts.some(({ part, itemsRead }) => part === "bindings" && itemsRead === 0));
  assert.match(result.reason, /bindings coverage is incomplete \(0 items read\)/u);
});

test("the scheduled collect path keeps collected parks and marks the park read incomplete", (t) => {
  const checkout = initRepo(t, "review-park-timeout-checkout-");
  git(checkout, ["remote", "add", "origin", "https://github.com/o/r.git"]);
  const dir = scratch(t, "review-park-timeout-");
  const triggersDir = scratch(t, "review-park-timeout-triggers-");
  writeFileSync(join(triggersDir, "b-build.json"), JSON.stringify({
    binding: {
      bindingId: "b-build",
      capacity: 1,
      overlap: "skip",
      launch: { cwd: checkout, workflowName: "pbi-build-queue", inputs: {} },
    },
    schedule: { intervalSeconds: 1800 },
  }));
  const listedRun = makeRun({ at: "2026-11-24T12:00:00Z" });
  const park = { ...parkComment, body: PARK("waiting on #4", "#4 merges") };
  const handlers = [
    [/archon workflow status/u, () => ok({ runs: [] })],
    [/workflow runs --all --json --verbose --open/u, () => ok({ runs: [] })],
    [/workflow runs --all --json --verbose/u, () => ok({ runs: [listedRun] })],
    [/archon workflow list/u, () => ok({ workflows: [{ name: "pbi-build-queue" }] })],
    [/archon project list/u, () => ok({ projects: [{ id: "p-or", kind: "repo", key: "o/r", default_cwd: checkout }] })],
    [/gh search issues/u, () => ok([{ number: 9, title: "nine" }])],
    [/issues\/9\/comments/u, () => ok([[park]])],
    [/issues\/4/u, () => timeout()],
  ];
  const run = routedRun(handlers);

  withWorkflowId(t, () =>
    collectCommand({
      dir,
    }, {
      run,
      git: runGit,
      triggersDir,
      packDir: dir,
      now: Date.parse("2026-11-25T00:00:00Z"),
      tasks: () => null,
    }),
  );
  const digest = readJson(files.digest(dir));

  assert.equal(digest.parks.length, 1);
  assert.equal(digest.parks[0].issue, 9);
  assert.equal(digest.parks[0].referencesComplete, false);
  assert.deepEqual(digest.parkRead, {
    complete: false,
    repositoriesRead: 0,
    repositoriesTotal: 1,
    parksRead: 1,
  });
});

test("the scheduled collect path keeps completed open-run evidence before a lookup timeout", (t) => {
  const dir = scratch(t, "review-open-timeout-");
  const triggersDir = scratch(t, "review-open-timeout-triggers-");
  const recent = makeRun({ at: "2026-11-24T12:00:00Z" });
  const open = [
    makeRun({ status: "failed", project: "p-or", inputs: { issue: "9" } }),
    makeRun({ status: "failed", project: "p-or", inputs: { issue: "10" } }),
  ];
  let issueReads = 0;
  const handlers = [
    [/archon workflow status/u, () => ok({ runs: [] })],
    [/workflow runs --all --json --verbose --open/u, () => ok({ runs: open })],
    [/workflow runs --all --json --verbose/u, () => ok({ runs: [recent] })],
    [/archon workflow list/u, () => ok({ workflows: [{ name: "pbi-build-queue" }] })],
    [/archon project list/u, () => ok({ projects: [{ id: "p-or", kind: "repo", key: "o/r" }] })],
    [/gh api repos\/o\/r\/issues\//u, () => {
      issueReads += 1;
      return issueReads === 2 ? timeout() : ok({ state: "open", title: "issue" });
    }],
  ];

  withWorkflowId(t, () =>
    collectCommand({
      dir,
    }, {
      run: routedRun(handlers),
      triggersDir,
      packDir: dir,
      now: Date.parse("2026-11-25T00:00:00Z"),
      tasks: () => null,
    }),
  );
  const digest = readJson(files.digest(dir));

  assert.equal(digest.open.length, 1);
  assert.deepEqual(digest.openRead, { complete: false, runsRead: 1 });
});

function withWorkflowId(t, action) {
  const original = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "daily-review-test";
  t.after(() => {
    if (original === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = original;
  });
  return action();
}

function routedRun(handlers) {
  return (command, args, options) => {
    const text = `${command} ${args.join(" ")}`;
    const response = handlers.find(([pattern]) => pattern.test(text))?.[1];
    if (response) return response();
    assert.fail(`unexpected ${text}; timeout ${options?.timeout}`);
  };
}

function timeout() {
  return { status: null, stdout: "", stderr: "", error: { code: "ETIMEDOUT" } };
}
