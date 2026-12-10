import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { retryingReads } from "./gh-read.mjs";
import { counted, countRequests, READS_FILE, readsPath, readTally, resetTally, saveTally } from "./gh-tally.mjs";
import { scratch } from "./testing.mjs";

const TLS_TIMEOUT = { status: 1, stdout: "", stderr: "net/http: TLS handshake timeout" };
const ANSWER = { status: 0, stdout: "{}", stderr: "" };

test("every try of a read counts as one request GitHub charges", () => {
  resetTally();
  const replies = [TLS_TIMEOUT, ANSWER];
  const read = retryingReads(() => replies.shift(), { pauses: [1], pause: () => {} });

  read("gh", ["api", "graphql"]);

  assert.deepEqual(counted(), { charged: 2, free: 0, uncounted: 0 });
  resetTally();
});

test("a run's reads file sits in its artifacts folder, beside the folder Archon writes its log to", () => {
  const logs = join("C:/w/o", "logs");
  assert.equal(readsPath({ LOG_DIR: logs, WORKFLOW_ID: "r1" }), join("C:/w/o", "artifacts", "runs", "r1", READS_FILE));
  assert.equal(readsPath({ WORKFLOW_ID: "r1" }), "");
  assert.equal(readsPath({ LOG_DIR: logs }), "");
});

test("a command that made requests adds one line to the run's reads file, and one that made none adds nothing", (t) => {
  const path = join(scratch(t, "tally-"), "runs", "r1", READS_FILE);
  resetTally();
  assert.equal(saveTally({ script: "pbi.mjs", command: "report", path }), false);
  assert.equal(existsSync(path), false);

  countRequests({ charged: 2, free: 1 });
  countRequests({ free: 209 });
  saveTally({ script: "pbi.mjs", command: "pick", at: "2026-12-10T13:57:12Z", path });
  resetTally();
  countRequests({ charged: 1 });
  saveTally({ script: "pbi.mjs", command: "route", at: "2026-12-10T14:05:00Z", path });
  resetTally();
  // A snapshot that failed reported no requests, and its line says so.
  countRequests({ uncounted: 1 });
  const at = "2026-12-10T14:30:00Z";
  saveTally({ script: "pbi.mjs", command: "pick", at, path });
  resetTally();
  writeFileSync(path, `${readFileSync(path, "utf8")}not a line\n`);

  assert.deepEqual(readTally(path), [
    { at: "2026-12-10T13:57:12Z", charged: 2, free: 210, uncounted: 0 },
    { at: "2026-12-10T14:05:00Z", charged: 1, free: 0, uncounted: 0 },
    { at, charged: 0, free: 0, uncounted: 1 },
  ]);
  assert.equal(readTally(join(path, "..", "missing.jsonl")), null);
});

test("a script run as an Archon node writes what it read to the run's reads file when it exits", (t) => {
  const home = scratch(t, "tally-run-");
  const logs = join(home, "logs");
  mkdirSync(logs);
  const script = join(home, "probe.mjs");
  const tally = pathToFileURL(join(import.meta.dirname, "gh-tally.mjs")).href;
  writeFileSync(script, [`import { countRequests } from ${JSON.stringify(tally)};`, "countRequests({ charged: 3 });"].join("\n"));
  const env = { ...process.env, LOG_DIR: logs, WORKFLOW_ID: "r9" };
  const file = join(home, "artifacts", "runs", "r9", READS_FILE);

  // Under a test, as this one is, the script's counts stay out of the run.
  assert.equal(spawnSync(process.execPath, [script, "read"], { encoding: "utf8", env }).status, 0);
  assert.equal(existsSync(file), false);

  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [script, "read"], { encoding: "utf8", env });

  assert.equal(run.status, 0, run.stderr);
  assert.equal(readTally(file)[0].charged, 3);
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([written.script, written.command], ["probe.mjs", "read"]);
});
