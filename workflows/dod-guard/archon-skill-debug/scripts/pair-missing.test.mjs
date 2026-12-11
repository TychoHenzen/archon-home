// E2: without both a clean and a rework run of the stage there is nothing
// to compare, so the pair step stops before it reads any transcript.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { archonDb } from "./testing/archon-db.mjs";
import { stage } from "./testing/events.mjs";
import { E1, SESSIONS } from "./testing/refine-runs.mjs";
import { transcripts } from "./testing/transcripts.mjs";

const DEBUG = fileURLToPath(new URL("./debug.mjs", import.meta.url));
const NO_REWORK =
  "stage refine-spec has no rework run (one after which the stage ran " +
  "again on the same issue) to compare against";
const NO_CLEAN =
  "stage refine-spec has no clean run (one that declared advanced and " +
  "never ran again on its issue) to compare against";
const session = (event) => event.data.session_id;

// The pair step as the workflow runs it: it exits 2 and writes nothing.
function pairFails(t, dataset) {
  const db = archonDb(t, dataset);
  const dir = scratch(t, "contrast-");
  const args = ["pair", `--dir=${dir}`, "--stage=refine-spec", `--db=${db}`];
  const result = spawnSync(process.execPath, [DEBUG, ...args], {
    encoding: "utf8",
  });
  assert.equal(result.status, 2, result.stderr);
  // It stops before any transcript is read.
  assert.deepEqual(readdirSync(dir), []);
  return result.stderr;
}

test("E2: a stage with no rework run stops naming that kind", (t) => {
  transcripts(t, SESSIONS);
  const events = E1.events.filter((event) => session(event) !== "s45a");
  const stderr = pairFails(t, { runs: E1.runs, events });
  assert.ok(stderr.includes(NO_REWORK), stderr);
  assert.doesNotMatch(stderr, /no clean run/);
});

test("E2: a stage with no clean run stops naming that kind", (t) => {
  transcripts(t, SESSIONS);
  // Only #45's runs, with its second run blocked too.
  const s45b = {
    session: "s45b",
    outcome: "blocked",
    step: "refine-spec",
    composed: false,
  };
  const blocked = (event) =>
    session(event) === "s45b" ? stage("run-b", event.at, s45b) : event;
  const events = E1.events
    .filter((event) => ["run-a", "run-b"].includes(event.run))
    .map(blocked);
  const stderr = pairFails(t, { runs: E1.runs, events });
  assert.ok(stderr.includes(NO_CLEAN), stderr);
  assert.doesNotMatch(stderr, /no rework run/);
});

test("E2: a stage with neither kind stops naming both", (t) => {
  const both = /has no clean run .* and no rework run .* records 0 runs/;
  assert.match(pairFails(t, { runs: [], events: [] }), both);
});
