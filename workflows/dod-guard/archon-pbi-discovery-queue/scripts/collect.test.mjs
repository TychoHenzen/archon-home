import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { project } from "../../archon-pbi/scripts/testing/fake-project.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { collectCommand, gather } from "./collect.mjs";
import { openHousekeeping } from "./housekeeping.mjs";
import { decided, record, recordComment } from "./testing/comments.mjs";
import { fakeGitHub } from "./testing/github.mjs";

test("an empty tick checks for discovery records without reading the Project", (t) => {
  const dir = scratch(t);
  const previousWorkflowId = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "tick-empty";
  t.after(() => {
    if (previousWorkflowId === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = previousWorkflowId;
  });
  const github = fakeGitHub();
  let projectReads = 0;
  const output = collectCommand(
    { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    { live: () => [], read: () => { projectReads += 1; return {}; } },
    github.run,
  );
  assert.deepEqual(JSON.parse(output), { state: "idle", count: 0, reason: "no discovery waits for a decision" });
  assert.equal(projectReads, 0);
  assert.equal(github.count("issue list --repo o/r --label pbi-discoveries"), 1);
});

test("a tick with a waiting discovery reads the Project before picking records", (t) => {
  const dir = scratch(t);
  const previousWorkflowId = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "tick-ready";
  t.after(() => {
    if (previousWorkflowId === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = previousWorkflowId;
  });
  const github = fakeGitHub({ labelled: [12], comments: { 12: [recordComment(100, 12, [record("A")])] } });
  let projectReads = 0;
  const output = collectCommand(
    { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    { live: () => [], read: () => { projectReads += 1; return {}; } },
    github.run,
  );
  assert.equal(JSON.parse(output).state, "ready");
  assert.equal(projectReads, 1);
});

test("the default backlog limit leaves records waiting at 16 roots and picks them at 15", (t) => {
  const dir = scratch(t);
  const previousWorkflowId = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "tick-backlog-limit";
  t.after(() => {
    if (previousWorkflowId === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = previousWorkflowId;
  });
  const waitingRecord = recordComment(100, 12, [record("A")]);
  const blockedGithub = fakeGitHub({ labelled: [12], comments: { 12: [waitingRecord] } });
  const blocked = JSON.parse(collectCommand(
    { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    { live: () => [], read: () => project(...Array.from({ length: 16 }, (_, index) => [index + 1, "Todo"])) },
    blockedGithub.run,
  ));
  assert.equal(blocked.state, "idle");
  assert.match(blocked.reason, /at or above waiting_limit 16/u);
  assert.equal(blockedGithub.calls.some((call) => call.includes("--input")), false);

  const readyDir = scratch(t);
  const readyGithub = fakeGitHub({ labelled: [12], comments: { 12: [waitingRecord] } });
  const ready = JSON.parse(collectCommand(
    { repository: "o/r", dir: readyDir, workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    { live: () => [], read: () => project(...Array.from({ length: 15 }, (_, index) => [index + 1, "Todo"])) },
    readyGithub.run,
  ));
  assert.equal(ready.state, "ready");
  assert.equal(ready.count, 1);
});

test("an active discovery run makes the tick busy without checking GitHub", (t) => {
  const dir = scratch(t);
  const previousWorkflowId = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "tick-busy";
  t.after(() => {
    if (previousWorkflowId === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = previousWorkflowId;
  });
  const github = fakeGitHub({ labelled: [12], comments: { 12: [recordComment(100, 12, [record("A")])] } });
  const output = collectCommand(
    { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    {
      live: () => [{ workflow_name: "pbi-discovery-queue", id: "another-tick", status: "running" }],
      read: () => assert.fail("busy ticks must not read the Project"),
    },
    github.run,
  );
  assert.equal(JSON.parse(output).state, "busy");
  assert.equal(github.calls.length, 0);
});

test("preview reports waiting records without writing and keeps settled or damaged labels", (t) => {
  const dir = scratch(t);
  const previousWorkflowId = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "tick-preview";
  t.after(() => {
    if (previousWorkflowId === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = previousWorkflowId;
  });
  const github = fakeGitHub({
    labelled: [12, 15, 18],
    comments: {
      12: [recordComment(100, 12, [record("A")])],
      15: [recordComment(200, 15, [{ ...record("settled"), decision: decided }])],
      18: [{ id: 300, author_association: "OWNER", body: "## Discoveries\n\n<!-- pbi-discoveries -->\n\nno block" }],
    },
  });
  const output = collectCommand(
    { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "16", "pick-only": "true" },
    { live: () => [], read: () => ({}) },
    github.run,
  );
  const result = JSON.parse(output);
  assert.equal(result.state, "preview");
  assert.match(result.reason, /would decide 1 of the 1 waiting/u);
  assert.match(result.reason, /unreadable: #18 comment 300/u);
  assert.equal(github.calls.some((call) => call.includes("--remove-label")), false);
  assert.equal(github.calls.some((call) => call.includes("--add-label") || call.includes("--input")), false);
});

test("a normal empty tick removes settled labels and leaves damaged labels", (t) => {
  const dir = scratch(t);
  const previousWorkflowId = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = "tick-empty-cleanup";
  t.after(() => {
    if (previousWorkflowId === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = previousWorkflowId;
  });
  const github = fakeGitHub({
    labelled: [15, 18],
    comments: {
      15: [recordComment(200, 15, [{ ...record("settled"), decision: decided }])],
      18: [{ id: 300, author_association: "OWNER", body: "## Discoveries\n\n<!-- pbi-discoveries -->\n\nno block" }],
    },
  });
  const output = collectCommand(
    { repository: "o/r", dir, workflow: "pbi-discovery-queue", "waiting-limit": "16" },
    { live: () => [], read: () => assert.fail("empty ticks must not read the Project") },
    github.run,
  );
  assert.equal(JSON.parse(output).state, "idle");
  assert.match(JSON.parse(output).reason, /unreadable: #18 comment 300/u);
  assert.equal(github.calls.some((call) => call.includes("15") && call.includes("--remove-label")), true);
  assert.equal(github.calls.some((call) => call.includes("18") && call.includes("--remove-label")), false);
});

test("gather takes undecided records from trusted comments and names settled and damaged issues", () => {
  const comments = {
    12: [recordComment(100, 12, [record("A"), { ...record("B"), decision: decided }]), { ...recordComment(101, 12, [record("C")]), author_association: "NONE" }],
    15: [recordComment(200, 15, [{ ...record("D"), decision: decided }])],
    18: [{ id: 300, author_association: "OWNER", body: "## Discoveries\n\n<!-- pbi-discoveries -->\n\nno block" }],
  };
  const found = gather(fakeGitHub({ comments, labelled: [18, 15, 12] }).run, { repository: "o/r" });
  assert.deepEqual(
    found.records.map(({ ref, title, run }) => [ref, title, run]),
    [["12/100/0", "A", "run-100"]],
  );
  assert.deepEqual(found.settled, [15]);
  assert.match(found.damaged[0], /^#18 comment 300: its records block is missing/u);
});

test("collect finds a repository's open combined housekeeping issues, oldest first", () => {
  assert.deepEqual(openHousekeeping(fakeGitHub({ housekeeping: { "o/r": [61, 52] } }).run, "o/r"), [52, 61]);
  assert.deepEqual(openHousekeeping(fakeGitHub().run, "o/r"), []);
});

// Both counts are read before anything else, so a bad value stops collect
// before it reads the Project or any comment.
test("collect wants --waiting-limit and --limit as whole numbers above 0", (t) => {
  const cwd = scratch(t);
  const script = fileURLToPath(new URL("./discovery.mjs", import.meta.url));
  const collect = (...args) => spawnSync(process.execPath, [script, "collect", "--repository=o/r", `--dir=${cwd}`, ...args], { cwd, encoding: "utf8" });
  assert.match(collect().stderr, /--waiting-limit must be a whole number above 0, not undefined/u);
  assert.match(collect("--waiting-limit=-1").stderr, /--waiting-limit must be a whole number above 0, not -1/u);
  assert.match(collect("--waiting-limit=16", "--limit=0").stderr, /--limit must be a whole number above 0, not 0/u);
});
