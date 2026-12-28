import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { RESUMES } from "./dead-marks.mjs";
import { deadRuns, STRANDED_HOURS, STRANDED_TICK_HOURS } from "./dead-query.mjs";
import { database, gaveUp, HOST, look, row, sweeper, ALIVE, DEAD } from "./testing/dead-runs.mjs";

test("only a quiet running run of ours, on this machine, whose process is gone is dead", (t) => {
  const path = database(t, [
    row("dead"),
    row("other-case", { owner: { host: "LAPTOP", pid: DEAD } }),
    row("live", { owner: { host: HOST, pid: ALIVE } }),
    row("paused", { status: "paused" }),
    row("pending", { status: "pending" }),
    row("failed", { status: "failed" }),
    row("elsewhere", { owner: { host: "other", pid: DEAD } }),
    row("unowned", { owner: null }),
    row("handing-over", { quiet: 1 }),
    row("by-hand", { workflow: "quick-pbi" }),
  ]);
  const found = deadRuns(path, look);
  assert.deepEqual(found.map(({ id }) => id), ["dead", "other-case"]);
  assert.deepEqual(found[0], { id: "dead", workflow: "pbi-build-work", cwd: "C:/repo", worktree: null });
});

test("a dead worker is resumed, and left alone while that resume starts", (t) => {
  const { resumed, abandoned, sweep } = sweeper(t, [row("w")]);
  sweep();
  sweep();
  assert.deepEqual(resumed, ["w"]);
  assert.deepEqual(abandoned, []);
});

test("a worker that keeps dying is resumed a few times and then abandoned", (t) => {
  const { resumed, abandoned, sweep, age } = sweeper(t, [row("w")]);
  for (let death = 0; death < RESUMES; death += 1) {
    sweep();
    age();
  }
  assert.equal(resumed.length, RESUMES);
  assert.deepEqual(abandoned, []);
  sweep();
  assert.equal(resumed.length, RESUMES);
  assert.deepEqual(abandoned, [gaveUp("w")]);
});

test("a dead tick and a dead dispatch run are abandoned at once", (t) => {
  const { resumed, abandoned, sweep } = sweeper(t, [
    row("tick", { workflow: "pbi-merge-queue" }),
    row("dispatch", { workflow: "pbi-dispatch" }),
  ]);
  sweep();
  assert.deepEqual(resumed, []);
  assert.deepEqual(abandoned, [gaveUp("tick"), gaveUp("dispatch")]);
});

test("a stage without a worker is resumed, as a worker is", (t) => {
  const { resumed, sweep } = sweeper(t, [row("review", { workflow: "daily-review" })]);
  sweep();
  assert.deepEqual(resumed, ["review"]);
});

test("a run Archon will not abandon does not stop the sweep", (t) => {
  const runs = ["a", "b"].map((id) => row(id, { workflow: "pbi-build-queue" }));
  const { abandoned, sweep } = sweeper(t, runs, { status: 1 });
  assert.equal(sweep(), "");
  assert.equal(abandoned.length, 2);
});

test("a dry run and a machine short of room touch nothing", (t) => {
  const { dir, resumed, abandoned, sweep } = sweeper(t, [row("w"), row("tick", { workflow: "pbi-merge-queue" })]);
  sweep({}, { "dry-run": "true" });
  mkdirSync(join(dir, "dispatch"));
  writeFileSync(join(dir, "dispatch", "room.json"), JSON.stringify({ short: "low on memory" }));
  sweep();
  assert.deepEqual([resumed, abandoned], [[], []]);
});

// Two starts from 2026-12-22 and 2026-12-24 that no process took stopped the
// write-off refine queue for five days.
test("a start no process took in twelve hours is abandoned, and a younger or taken one is left", (t) => {
  const lost = { status: "pending", owner: null, quiet: STRANDED_HOURS * 60 + 1 };
  const { resumed, abandoned, logged, sweep } = sweeper(t, [
    row("lost-tick", { ...lost, workflow: "pbi-refine-queue" }),
    row("lost-worker", { ...lost, workflow: "pbi-refine-work" }),
    row("waiting", { ...lost, quiet: 60 }),
    row("taken", { ...lost, owner: { host: HOST, pid: ALIVE } }),
    row("by-hand", { ...lost, workflow: "quick-pbi" }),
  ]);
  sweep();
  assert.deepEqual(resumed, []);
  assert.deepEqual(abandoned, [gaveUp("lost-tick"), gaveUp("lost-worker")]);
  const said = `pbi-refine-work run lost-worker, which no process took in ${STRANDED_HOURS} hours, was abandoned`;
  assert.ok(logged.join("").includes(said), logged.join(""));
});

// A pbi-dispatch start from 2026-12-28 02:42 UTC that no process took had every
// later fire of Odd Assembly's dispatch binding skipped for eight hours.
test("a tick no process took is abandoned after an hour, and a worker of that age is left", (t) => {
  const lost = { status: "pending", owner: null, quiet: STRANDED_TICK_HOURS * 60 + 1 };
  const { resumed, abandoned, logged, sweep } = sweeper(t, [
    row("lost-dispatch", { ...lost, workflow: "pbi-dispatch" }),
    row("lost-tick", { ...lost, workflow: "pbi-build-queue" }),
    row("young-tick", { ...lost, workflow: "pbi-dispatch", quiet: STRANDED_TICK_HOURS * 60 - 1 }),
    row("taken-tick", { ...lost, workflow: "pbi-dispatch", owner: { host: HOST, pid: ALIVE } }),
    row("worker", { ...lost, workflow: "pbi-build-work" }),
  ]);
  sweep();
  assert.deepEqual(resumed, []);
  assert.deepEqual(abandoned, [gaveUp("lost-dispatch"), gaveUp("lost-tick")]);
  const said = "pbi-dispatch run lost-dispatch, which no process took in 1 hour, was abandoned";
  assert.ok(logged.join("").includes(said), logged.join(""));
});
