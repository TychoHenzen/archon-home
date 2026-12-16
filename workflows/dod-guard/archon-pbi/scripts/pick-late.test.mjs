// A pick that cannot finish reading the Project in time ends its tick busy
// instead of failing the run (#89, E1).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { project } from "./testing/fake-project.mjs";
import * as slow from "./testing/slow-github.mjs";

const { github, lateReason, never, pickOf, wait } = slow;
const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));
const REPORT = fileURLToPath(new URL("./pbi-report.mjs", import.meta.url));

// Runs the script of the `command` node on `dir`, as close and report run
// after pick: report has a script of its own (pbi-report.mjs).
function node(dir, command, ...args) {
  const argv = [command === "report" ? REPORT : PBI, command, `--dir=${dir}`, ...args];
  const ran = spawnSync(process.execPath, argv, { cwd: dir, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}

for (const queue of ["refine", "build", "merge"]) {
  test(`E1: a late ${queue} queue pick is busy, and the run completes`, (t) => {
    const dir = scratch(t, "pbi-late-");
    const { ran, reads } = github({ slow: ["snapshot"] });
    const started = Date.now();
    const deadline = started + 1000;
    const late = pickOf(queue, dir, { reads, deadline });

    const reason = lateReason(deadline);
    const ranOut = new Date(deadline).toISOString();
    assert.deepEqual(late, { state: "busy", issue: null, reason, ranOut });
    const quick = "the pick stopped reading at its limit";
    assert.ok(Date.now() - started < 15_000, quick);
    assert.deepEqual(ran, ["snapshot"]);

    // Close then ends the run as a tick that took no root and parks
    // nothing, and report says why.
    slow.writePick(dir, { queue, ...late }, new Date(started).toISOString());
    const busy = `busy: ${reason}`;
    const tick = { discoveries: 0, parked: false, issue: null, reason: busy };
    const closed = node(dir, "close", "--max-steps=20");
    assert.deepEqual(closed, { ...tick, released: "", steps: [] });
    const report = { state: "busy", issue: null, reason: busy, roots: [] };
    assert.deepEqual(node(dir, "report"), report);
  });
}

test("E1: a late merge queue pick keeps the closure apply it made", (t) => {
  const applied = { slow: ["snapshot#2"], closes: [{ number: 5 }] };
  const { ran, reads } = github(applied);
  const deadline = Date.now() + 1000;
  const dir = scratch(t, "pbi-late-merge-");
  const late = pickOf("merge", dir, { reads, deadline });

  assert.deepEqual([late.state, late.reason], ["busy", lateReason(deadline)]);
  const kept = "nothing undid the apply";
  assert.deepEqual(ran, ["snapshot", "plan", "apply", "snapshot"], kept);
});

// `fake` with every closure command running on until 50 ms past `deadline`.
function overrun(fake, deadline) {
  const run = (...call) => {
    const out = fake.reads.run(...call);
    wait(deadline - Date.now() + 50);
    return out;
  };
  return { ran: fake.ran, reads: { ...fake.reads, run } };
}

test("E1: a read that ends past the limit starts no other read", (t) => {
  const deadline = Date.now() + 300;
  const epics = overrun(github(), deadline);
  const unread = { ...epics.reads, epics: never("the epics") };
  const dir = scratch(t, "pbi-late-epics-");
  const late = pickOf("build", dir, { reads: unread, deadline });
  assert.deepEqual([late.state, late.reason], ["busy", lateReason(deadline)]);
  assert.deepEqual(epics.ran, ["snapshot"]);

  const later = Date.now() + 300;
  const pulls = github({ state: project([3, "In Progress"]) });
  const slowEpics = () => {
    wait(later - Date.now() + 50);
    return [];
  };
  const pull = () => never("a pull request");
  const reads = { ...pulls.reads, epics: slowEpics, pulls: pull };
  const at = scratch(t, "pbi-late-pulls-");
  const stopped = pickOf("merge", at, { reads, deadline: later });
  const why = [stopped.state, stopped.reason];
  assert.deepEqual(why, ["busy", lateReason(later)]);
});
