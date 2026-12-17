// A pick that finds the Project changed while it read it ends its tick busy
// instead of failing the run (#205, E1). A real read failure still fails it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OFFLINE, unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { lateSweep } from "./reask-tick.mjs";
import { changing, failingSnapshot } from "./testing/failing-snapshot.mjs";
import { pickOf, writePick } from "./testing/slow-github.mjs";

const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));
const REPORT = fileURLToPath(new URL("./pbi-report.mjs", import.meta.url));

// Runs the script of the `command` node on `dir`, as close and report run
// after pick: report has a script of its own (pbi-report.mjs).
function node(dir, command, ...args) {
  const file = command === "report" ? REPORT : PBI;
  const argv = [file, command, `--dir=${dir}`, ...args];
  const ran = spawnSync(process.execPath, argv, { cwd: dir, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}

const CHANGED =
  /^The Project changed while it was read \(the read found 62 items and the Project reports 63\), .*the next tick reads the Project again$/u;

for (const queue of ["refine", "build", "merge"]) {
  test(`E1: a ${queue} queue pick that found the Project changed is busy and chooses no issue, and the run completes`, (t) => {
    const dir = scratch(t, "pbi-changed-");
    const { ran, reads } = changing(62, 63);

    const picked = pickOf(queue, dir, { reads, deadline: null });

    assert.deepEqual([picked.state, picked.issue, picked.changed], ["busy", null, true]);
    assert.match(picked.reason, CHANGED);
    assert.deepEqual(Object.keys(picked).sort(), ["changed", "issue", "reason", "state"]);
    // Keeps: a short list is never planned from, so the merge queue neither
    // plans nor applies the closure plan.
    assert.deepEqual(ran, ["snapshot"]);

    // Close then ends the run as a tick that took no root and parks nothing,
    // and report says why.
    writePick(dir, { queue, ...picked });
    const busy = `busy: ${picked.reason}`;
    const tick = { discoveries: 0, parked: false, issue: null, reason: busy };
    assert.deepEqual(node(dir, "close", "--max-steps=20"), { ...tick, released: "", steps: [] });
    const report = { state: "busy", issue: null, reason: busy, roots: [] };
    assert.deepEqual(node(dir, "report"), report);
  });
}

test("E1: the sweep of parked issues skips the tick whose pick found the Project changed, and takes no read", (t) => {
  const dir = scratch(t, "pbi-changed-sweep-");
  const { reads } = changing(62, 63);
  const picked = pickOf("build", dir, { reads, deadline: null });
  const chosen = writePick(dir, { queue: "build", ...picked });

  assert.equal(lateSweep(chosen), picked.reason);
  assert.match(lateSweep(chosen), CHANGED);
});

test("Keeps: a snapshot that fails with a refusal or a missing scope still fails the pick", (t) => {
  const refusals = [
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: gh: Resource not accessible by personal access token (HTTP 403)",
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: gh: Not Found (HTTP 404)",
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: gh: your authentication token is missing required scopes [read:project]",
  ];
  for (const line of refusals) {
    const { reads } = failingSnapshot(line);

    assert.throws(
      () => pickOf("merge", scratch(t, "pbi-refused-"), { reads, deadline: null }),
      (error) => error.name !== "ProjectChanged" && error.stderr.includes(line),
      line,
    );
  }
});

test("Keeps: a lost connection and a read that ran out of retries still end the tick as offline", (t) => {
  const lines = [
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: dial tcp: lookup api.github.com: no such host",
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: " +
      'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
  ];
  for (const line of lines) {
    const { reads } = failingSnapshot(line);
    const take = () => pickOf("build", scratch(t, "pbi-offline-"), { reads, deadline: null });
    const offline = (reason) => ({ state: "busy", issue: null, reason, offline: true });

    const picked = unlessOffline(take, offline);

    assert.deepEqual([picked.state, picked.offline, picked.changed], ["busy", true, undefined]);
    assert.ok(picked.reason.startsWith(OFFLINE), picked.reason);
  }
});
