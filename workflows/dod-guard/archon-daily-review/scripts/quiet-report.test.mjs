// The digest's name for a switched-off Windows timer, and the rules that tell
// the review to report it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BUILD, DISPATCH, rowOf } from "./testing/quiet-bindings.mjs";
import { digestOver } from "./testing/window-digest.mjs";

const NOW = Date.parse("2026-12-23T10:00:00Z");
const text = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\s+/gu, " ");

// E3: Windows' own timer.
test("E3: a dispatch binding's row names its scheduled task and says it is disabled", (t) => {
  const tasks = [
    { name: "Archon-dod-guard-pbi-dispatch", enabled: false },
    { name: "Archon-write-off-pbi-dispatch", enabled: true },
  ];
  const { digest } = digestOver(t, [], { now: NOW, bindings: [DISPATCH, BUILD], tasks });

  assert.deepEqual(rowOf(digest, DISPATCH.id).task, { name: "Archon-dod-guard-pbi-dispatch", enabled: false });
  assert.equal(rowOf(digest, BUILD.id).task, null);
  assert.equal(digest.scheduledTasksRead, true);
});

test("a machine whose tasks cannot be read gives no task and says so", (t) => {
  const { digest } = digestOver(t, [], { now: NOW, bindings: [DISPATCH] });

  assert.equal(rowOf(digest, DISPATCH.id).task, null);
  assert.equal(digest.scheduledTasksRead, false);
});

// E4: the rules the review decides by.
test("E4: the policy tells the review to report each stopped repository, naming the run to cancel or the task", () => {
  const policy = text("../policy.md");
  assert.match(policy, /one finding per repository/u);
  assert.match(policy, /activeWorkers/u);
  assert.match(policy, /worker's run id with the queue's `lastStartedAt`/u);
  assert.match(policy, /`stopped`/u);
  assert.match(policy, /`stuck`/u);
  assert.match(policy, /run to cancel/u);
  assert.match(policy, /task to turn back on/u);
  const guide = text("../commands/review.md");
  assert.match(guide, /`stuck`:/u);
  assert.match(guide, /`lastStartedAt`/u);
});
