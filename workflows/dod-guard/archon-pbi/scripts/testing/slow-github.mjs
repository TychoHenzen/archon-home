// GitHub as a pick reads it through the closure commands (closure-run.mjs),
// faked for the tests of a pick's own time limit (deadline.mjs, #89): any
// command can be made to read for a minute, and the pick runs the real read.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fullSnapshot, GITHUB } from "../closure-run.mjs";
import { pickRead } from "../pick-read.mjs";
import { project, REPO } from "./fake-project.mjs";

const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const budget = { remaining: 4000, limit: 5000, reset: 0 };
const plenty = () => ({ core: budget, graphql: budget });
// A process that keeps running for a minute, as a slow read does.
const A_MINUTE = ["-e", "setTimeout(() => {}, 60_000)"];

// The reason a pick gives when it ran out of time at `deadline`.
export const lateReason = (deadline) =>
  "The pick ran out of time: it reached its 8-minute limit at " +
  `${clock(deadline)} UTC before it finished reading the Project, so this ` +
  "tick picks nothing and the next tick picks again";

export const never = (what) => () => {
  throw new Error(`${what} was read`);
};

// Holds this thread for `ms`, as a read that takes that long does.
export const wait = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(ms, 0));

const outputOf = (args) =>
  args.find((arg) => arg.startsWith("--output="))?.slice("--output=".length);

// A command that answers at once: snapshot and annotate write `state` to
// their output, and plan plans `closes`.
function answer({ state, closes }, command, args) {
  const output = outputOf(args);
  if (output) {
    writeFileSync(output, JSON.stringify(state));
  }
  const plan = { closes, statusRepairs: [] };
  return command === "plan" ? JSON.stringify(plan) : "";
}

// A command named in `slow`, or one by its turn as "snapshot#2", runs a real
// process that would keep reading for a minute. `ran` lists the commands in
// the order they started.
export function github({ state = project(), slow = [], closes = [] } = {}) {
  const ran = [];
  const run = (file, [, command, ...args], options) => {
    ran.push(command);
    const turn = `${command}#${ran.filter((name) => name === command).length}`;
    if (slow.includes(command) || slow.includes(turn)) {
      return execFileSync(file, A_MINUTE, options);
    }
    return answer({ state, closes }, command, args);
  };
  const reads = { run, limits: plenty, epics: () => [], pulls: () => () => [] };
  return { ran, reads };
}

// A pick of `queue` through the real read (pick-queue.mjs pickQueue and
// closure-run.mjs fullSnapshot), against `reads`. It has no saved snapshot to
// reuse, as a fire that has work has none, so it reads the whole Project.
export function pickOf(queue, dir, { reads, deadline, preview = false }) {
  const limits = { todoLimit: 8, mergeLimit: 3, flow: "plan", deadline };
  const options = { queue, repository: REPO, dir, preview, ...limits };
  const github = { ...GITHUB, ...reads };
  const seams = {
    store: "",
    limits: github.limits,
    take: (query) => fullSnapshot(query, github),
    readPulls: github.pulls(REPO),
    held: () => new Map(),
  };
  return pickRead(options, seams);
}

// What pick writes to pick.json, which close and reask read after it.
export function writePick(dir, picked, at = new Date().toISOString()) {
  const chosen = join(dir, "pick.json");
  writeFileSync(chosen, JSON.stringify({ repository: REPO, ...picked, at }));
  return chosen;
}
