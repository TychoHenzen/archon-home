// A pick that cannot finish reading the Project in time ends its tick busy
// instead of failing the run (#89), and the sweep after it reads nothing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { LOW_BUDGET } from "../../archon-shared/scripts/gh-budget.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { inTime, isOutOfTime, OUT_OF_TIME, PICK_MS, timeoutFor, unlessLate } from "./deadline.mjs";
import { lateSweep, pickRead, reaskOf } from "./pbi.mjs";
import { closure, readQueue } from "./queue.mjs";

const PBI = fileURLToPath(new URL("./pbi.mjs", import.meta.url));
const PACK = fileURLToPath(new URL("../../", import.meta.url));
const pbi = (args, cwd) => spawnSync(process.execPath, [PBI, ...args], { cwd, encoding: "utf8" });
const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const lateReason = (deadline) =>
  `The pick ran out of time: it reached its 8-minute limit at ${clock(deadline)} UTC ` +
  "before it finished reading the Project, so this tick picks nothing and the next tick picks again";

// The snapshot of a Project, in the shape closure.mjs writes it.
const REPO = "o/r";
const item = (number, status) => ({
  id: `I${number}`,
  contentType: "Issue",
  repository: REPO,
  content: { number, repository: REPO },
  fields: [
    { name: "Status", value: status },
    { name: "Parent issue", value: null },
    { name: "Linked pull requests", value: [] },
  ],
});
const issue = (number) => ({
  number,
  repository: REPO,
  state: "open",
  state_reason: null,
  title: `issue ${number}`,
  body: "",
  parent: null,
  children: [],
  blockedBy: [],
  comments: [],
});
const project = (...roots) => ({
  repository: REPO,
  defaultBranch: "main",
  today: "2026-12-09",
  items: roots.map(([number, status]) => item(number, status)),
  issues: roots.map(([number]) => issue(number)),
  pullRequests: [],
  branches: roots.filter(([, status]) => status === "In Progress").map(([number]) => ({ name: `codex/${number}-x`, openPullRequest: true })),
});

const plenty = () => ({ core: { remaining: 4000, limit: 5000, reset: 0 }, graphql: { remaining: 4000, limit: 5000, reset: 0 } });
const never = (what) => () => {
  throw new Error(`${what} was read`);
};
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(ms, 0));

// A stubbed GitHub for the closure commands. A command named in `slow`, or a
// snapshot by its turn as "snapshot#2", runs a real process that would keep
// reading for a minute; every other command answers at once from `state`.
// `ran` lists the commands in the order they started.
function github({ state = project(), slow = [], closes = [] } = {}) {
  const ran = [];
  let snapshots = 0;
  const run = (file, [, command, ...args], options) => {
    ran.push(command);
    snapshots += command === "snapshot" ? 1 : 0;
    if (slow.includes(command) || slow.includes(`${command}#${snapshots}`)) {
      return execFileSync(file, ["-e", "setTimeout(() => {}, 60_000)"], options);
    }
    const output = args.find((arg) => arg.startsWith("--output="))?.slice("--output=".length);
    if (output) {
      writeFileSync(output, JSON.stringify(state));
    }
    return command === "plan" ? JSON.stringify({ closes, statusRepairs: [] }) : "";
  };
  return { ran, reads: { run, limits: plenty, epics: () => [], pulls: () => () => [] } };
}

// A pick of `queue` through the real read, readQueue, against `reads`.
const pickOf = (queue, dir, reads, deadline, preview = false) =>
  pickRead(
    { queue, repository: REPO, dir, preview, todoLimit: 8, mergeLimit: 3, flow: "plan", deadline },
    { read: (options) => readQueue(options, reads), held: () => new Map() },
  );

test("the pick's limit is 8 minutes, and leaves it 2 to report before every queue's pick node times out", () => {
  assert.equal(PICK_MS, 8 * 60_000);
  for (const queue of ["refine", "build", "merge"]) {
    const yaml = readFileSync(join(PACK, `archon-pbi-${queue}-queue/pbi-${queue}-queue.yaml`), "utf8");
    const node = /- id: pick\r?\n(?:\s*(?:#.*|depends_on: .*)\r?\n)*\s*timeout: (\d+)/u.exec(yaml);
    assert.ok(node, `the ${queue} queue's pick node sets a timeout`);
    assert.ok(Number(node[1]) - PICK_MS >= 2 * 60_000, `the ${queue} queue's pick node times out at ${node[1]} ms`);
  }
});

test("no read starts once the limit has passed, and a read with no limit gets no timeout", () => {
  const deadline = Date.parse("2026-12-09T22:38:00Z");
  assert.equal(timeoutFor(deadline, deadline - 1500.5), 1501);
  assert.equal(timeoutFor(null), 0);
  assert.doesNotThrow(() => inTime(null));
  for (const now of [deadline, deadline + 1]) {
    assert.throws(() => inTime(deadline, now), (error) => isOutOfTime(error) && error.message === lateReason(deadline));
  }
  assert.ok(lateReason(deadline).startsWith(OUT_OF_TIME));
  assert.equal(unlessLate(() => inTime(deadline, deadline), (error) => error.deadline), deadline);
  assert.throws(() => unlessLate(never("the Project"), () => "late"), /the Project was read/u);
});

test("a closure command still reading at the limit is stopped, and none starts after it", () => {
  const { ran, reads } = github({ slow: ["snapshot"] });
  const started = Date.now();
  const deadline = started + 500;
  const args = ["snapshot", "--repository=o/r", "--output=s.json"];
  assert.throws(() => closure(args, reads.run, deadline), (error) => isOutOfTime(error) && error.message === lateReason(deadline));
  assert.ok(Date.now() - started < 15_000, "the stubbed read would have run a minute");
  assert.throws(() => closure(args, reads.run, deadline), isOutOfTime);
  assert.deepEqual(ran, ["snapshot"], "the second command never started");
});

for (const queue of ["refine", "build", "merge"]) {
  test(`E1: a ${queue} queue pick whose Project read runs past its limit is busy, and the run completes`, (t) => {
    const dir = scratch(t, "pbi-late-");
    const { ran, reads } = github({ slow: ["snapshot"] });
    const started = Date.now();
    const deadline = started + 1000;
    const late = pickOf(queue, dir, reads, deadline);

    assert.deepEqual(late, { state: "busy", issue: null, reason: lateReason(deadline), ranOut: new Date(deadline).toISOString() });
    assert.ok(Date.now() - started < 15_000, "the pick stopped reading at its limit");
    assert.deepEqual(ran, ["snapshot"]);

    // What pick writes to pick.json for close, which then ends the run as a
    // tick that took no root and parks nothing, and report says why.
    writeFileSync(join(dir, "pick.json"), JSON.stringify({ queue, repository: REPO, ...late, at: new Date(started).toISOString() }));
    const closed = pbi(["close", `--dir=${dir}`, "--max-steps=20"], dir);
    assert.equal(closed.status, 0, closed.stderr);
    const reason = `busy: ${lateReason(deadline)}`;
    assert.deepEqual(JSON.parse(closed.stdout), { discoveries: 0, parked: false, issue: null, reason, released: "", steps: [] });
    const reported = pbi(["report", `--dir=${dir}`], dir);
    assert.equal(reported.status, 0, reported.stderr);
    assert.deepEqual(JSON.parse(reported.stdout), { state: "busy", issue: null, reason: `busy: ${lateReason(deadline)}`, roots: [] });
  });
}

test("E1: a merge queue pick that runs out after its closure apply keeps what it applied", (t) => {
  const { ran, reads } = github({ slow: ["snapshot#2"], closes: [{ number: 5 }] });
  const deadline = Date.now() + 1000;
  const late = pickOf("merge", scratch(t, "pbi-late-merge-"), reads, deadline);

  assert.deepEqual([late.state, late.reason], ["busy", lateReason(deadline)]);
  assert.deepEqual(ran, ["snapshot", "plan", "apply", "snapshot"], "nothing undid the apply");
});

test("E1: a read that ends past the limit starts no other read", (t) => {
  const deadline = Date.now() + 300;
  const epics = github();
  epics.reads.run = ((run) => (...call) => {
    const out = run(...call);
    wait(deadline - Date.now() + 50);
    return out;
  })(epics.reads.run);
  const late = pickOf("build", scratch(t, "pbi-late-epics-"), { ...epics.reads, epics: never("the epics") }, deadline);
  assert.deepEqual([late.state, late.reason], ["busy", lateReason(deadline)]);
  assert.deepEqual(epics.ran, ["snapshot"]);

  const later = Date.now() + 300;
  const pulls = github({ state: project([3, "In Progress"]) });
  const slowEpics = () => {
    wait(later - Date.now() + 50);
    return [];
  };
  const unread = { ...pulls.reads, epics: slowEpics, pulls: () => never("a pull request") };
  const stopped = pickOf("merge", scratch(t, "pbi-late-pulls-"), unread, later);
  assert.deepEqual([stopped.state, stopped.reason], ["busy", lateReason(later)]);
});

test("E2: the sweep after a pick that ran out of time skips with its reason and reads nothing", (t) => {
  const dir = scratch(t, "pbi-late-sweep-");
  const deadline = Date.now() + 500;
  const late = pickOf("build", dir, github({ slow: ["snapshot"] }).reads, deadline);
  const chosen = join(dir, "pick.json");
  writeFileSync(chosen, JSON.stringify({ queue: "build", repository: REPO, ...late, at: new Date().toISOString() }));
  const options = { workflow: "pbi-build-queue", repository: REPO, dir: join(dir, "reask"), picked: join(dir, "annotated.json"), chosen };

  const report = reaskOf(options, { busy: never("Archon's live runs"), take: never("the Project") });
  const skipped = `${lateReason(deadline)}; the sweep skips this tick too, rather than read the Project on a machine this slow`;
  assert.deepEqual(report, { asked: [], unparked: [], released: [], retried: [], stuck: [], waiting: [], problems: [], later: [], skipped });
});

test("Keeps: a pick that finishes in time takes its root from what it just read", (t) => {
  const dir = scratch(t, "pbi-in-time-");
  const deadline = Date.now() + PICK_MS;
  const before = github({ state: project([1, "Backlog"], [2, "Backlog"]) });
  assert.deepEqual(pickOf("refine", dir, before.reads, deadline), { state: "picked", issue: 1, reason: "Backlog" });
  const after = github({ state: project([2, "Backlog"]) });
  assert.deepEqual(pickOf("refine", dir, after.reads, deadline), { state: "picked", issue: 2, reason: "Backlog" });
  assert.deepEqual(after.ran, ["snapshot", "annotate"]);
});

test("Keeps: the merge queue still takes its two snapshots around the closure apply", (t) => {
  const deadline = Date.now() + PICK_MS;
  const idle = { state: "idle", issue: null, reason: "no root waits for the merge queue" };
  const applied = github({ closes: [{ number: 5 }] });
  assert.deepEqual(pickOf("merge", scratch(t, "pbi-merge-apply-"), applied.reads, deadline), idle);
  assert.deepEqual(applied.ran, ["snapshot", "plan", "apply", "snapshot", "annotate"]);
  const nothing = github();
  pickOf("merge", scratch(t, "pbi-merge-plan-"), nothing.reads, deadline);
  assert.deepEqual(nothing.ran, ["snapshot", "plan", "annotate"]);
  const preview = github({ closes: [{ number: 5 }] });
  pickOf("merge", scratch(t, "pbi-merge-preview-"), preview.reads, deadline, true);
  assert.deepEqual(preview.ran, ["snapshot", "annotate"]);
});

test("Keeps: a tick with too little GitHub budget still ends as busy, reading nothing", (t) => {
  const { ran, reads } = github();
  const short = () => ({ core: { remaining: 12, limit: 5000, reset: 1765320000 }, graphql: { remaining: 4000, limit: 5000, reset: 0 } });
  const busy = pickOf("build", scratch(t, "pbi-short-"), { ...reads, limits: short }, Date.now() + PICK_MS);
  assert.deepEqual([busy.state, busy.issue, busy.ranOut], ["busy", null, undefined]);
  assert.ok(busy.reason.startsWith(LOW_BUDGET), busy.reason);
  assert.deepEqual(ran, []);
});

test("Keeps: the sweep goes on to the pick's snapshot after a pick that did not run out of time", (t) => {
  const dir = scratch(t, "pbi-sweep-on-");
  const chosen = join(dir, "pick.json");
  assert.equal(lateSweep(chosen), "", "a pick that failed wrote no pick.json");
  assert.equal(lateSweep(undefined), "");
  for (const state of ["idle", "picked", "busy"]) {
    writeFileSync(chosen, JSON.stringify({ queue: "build", repository: REPO, state, issue: null, reason: "no root waits for the build queue" }));
    assert.equal(lateSweep(chosen), "");
  }
});
