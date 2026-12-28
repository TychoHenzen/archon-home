import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { readLateAnswer, startedAfter } from "./dispatch-started.mjs";

const FIRE = { stage: "review", at: "2026-12-20T09:33:11.577Z" };
const NOW = Date.parse("2026-12-20T10:03:00Z");
const binding = "review-binding";

function receiptsDb(t, runs = []) {
  const path = join(scratch(t), "archon.db");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE remote_agent_start_receipts (id TEXT, received_at TEXT); " +
      "CREATE TABLE remote_agent_start_receipt_bindings (receipt_id TEXT, binding_id TEXT); " +
      "CREATE TABLE remote_agent_workflow_runs (id TEXT, started_at TEXT, metadata TEXT)",
  );
  const addReceipt = db.prepare("INSERT INTO remote_agent_start_receipts VALUES (?, ?)");
  const addBinding = db.prepare("INSERT INTO remote_agent_start_receipt_bindings VALUES (?, ?)");
  const addRun = db.prepare("INSERT INTO remote_agent_workflow_runs VALUES (?, ?, ?)");
  for (const [id, startedAt, metadata] of runs) {
    const receipt = metadata.resource_start?.receiptId;
    if (receipt) {
      addReceipt.run(receipt, FIRE.at);
      addBinding.run(receipt, metadata.resource_start.bindingId);
    }
    addRun.run(id, startedAt, JSON.stringify(metadata));
  }
  db.close();
  return path;
}

test("startedAfter uses the exact receipt and binding instead of another run of the workflow", (t) => {
  const path = receiptsDb(t, [
    ["manual-run", "2026-12-20 09:50:00", { inputs: { issue: "272" } }],
    ["confirmed-run", "2026-12-20 10:02:16", { resource_start: { receiptId: "receipt-1", bindingId: binding } }],
    ["other-binding", "2026-12-20 10:02:20", { resource_start: { receiptId: "receipt-2", bindingId: "other" } }],
  ]);
  assert.equal(startedAfter({ ...FIRE, id: binding }, NOW, { path }), "confirmed-run");
});

test("E2: a manually started run of the workflow is not an answer to the silent launch", (t) => {
  const path = receiptsDb(t, [["manual-run", "2026-12-20 09:50:00", { inputs: { issue: "272" } }]]);
  assert.equal(startedAfter({ ...FIRE, id: binding }, NOW, { path }), null);
});

test("startedAfter finds a confirmed run beyond 100 newer runs", (t) => {
  const runs = [
    ["old-confirmed", "2026-12-20 10:02:16", { resource_start: { receiptId: "receipt-1", bindingId: binding } }],
  ];
  for (let index = 0; index < 100; index += 1) {
    runs.push([`newer-${index}`, "2026-12-20 10:02:17", { inputs: { issue: String(index) } }]);
  }
  const path = receiptsDb(t, runs);
  assert.equal(startedAfter({ ...FIRE, id: binding }, NOW, { path }), "old-confirmed");
});

test("startedAfter leaves a silent launch unmatched and reports database lookup failures", (t) => {
  const path = receiptsDb(t);
  assert.equal(startedAfter({ ...FIRE, id: binding }, NOW, { path }), null);
  assert.equal(startedAfter(FIRE, NOW, { path }), null);
  assert.throws(() => startedAfter({ ...FIRE, id: binding }, NOW, { path: join(path, "missing") }));
});

test("readLateAnswer marks a fire with no receipt and no error line as silent, and no other", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "stdout.txt"), "");
  assert.equal(readLateAnswer({ dir }).silent, true);
  writeFileSync(join(dir, "stderr.txt"), "boom");
  assert.equal(readLateAnswer({ dir }).silent, false);
  writeFileSync(join(dir, "stdout.txt"), JSON.stringify({ outcome: "no_match" }));
  assert.equal(readLateAnswer({ dir }).silent, false);
  assert.equal(readLateAnswer({ dir: join(dir, "gone") }).silent, undefined);
});
