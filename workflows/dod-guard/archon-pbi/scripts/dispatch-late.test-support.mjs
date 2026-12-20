// What the tests of dispatch-late share: a repository with one daily stage and
// whole runs of plan and fire over its record folder, with the clock and the
// fires' processes as seams.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fireCommand, planCommand, reportCommand } from "./dispatch.mjs";
import { writeState } from "./dispatch-state.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
export const REPO = "o/r";
export const HOUR = 3_600_000;
// The stage's start yesterday at 09:00, and the fire of today at 10:00.
export const YESTERDAY = Date.parse("2026-12-14T09:00:00Z");
export const TEN = Date.parse("2026-12-15T10:00:00Z");
export const iso = (ms) => new Date(ms).toISOString();

const receipt = (binding) => JSON.stringify({ outcome: "matched", bindings: [{ status: "complete", ...binding }] });
export const admitted = receipt({ requestStatus: "admitted", disposition: { runId: "run-new" } });
export const skipped = receipt({ requestStatus: "skipped" });
export const refused = receipt({ error: "resource_capacity_conflict", requestStatus: "x" });
export const preparing = receipt({ status: "preparing" });
export const answers = (stdout) => () => ({ status: 0, stdout, stderr: "" });
// The look for a run Archon started after a fire: none, unless a test says so.
const none = () => null;
const idle = () => ({ state: "idle", issue: null, reason: "idle" });

// A repository whose only stage is a daily one, started yesterday at 09:00.
export function layout(t) {
  const root = scratch(t);
  const made = { triggers: join(root, "triggers"), state: join(root, "state"), dir: join(root, "run") };
  mkdirSync(made.triggers, { recursive: true });
  mkdirSync(made.dir, { recursive: true });
  const launch = { cwd: process.cwd(), workflowName: "pbi-metrics", inputs: {}, isolation: { kind: "default" } };
  const binding = { version: 1, binding: { bindingId: "o-review", launch }, schedule: { intervalSeconds: 86400 } };
  writeFileSync(join(made.triggers, "o-review.json"), JSON.stringify(binding));
  writeState(made.state, REPO, { stages: { metrics: { at: iso(YESTERDAY), run: "run-old" } } });
  return made;
}

// Only the plan node of the run at `now`, as a run that stops after it leaves
// the record. The fires' processes have all ended.
export function planOnly({ triggers, state, dir }, now) {
  const preview = () => ({ state: "idle", issue: null, reason: "idle" });
  planCommand({ dir, repository: REPO }, { triggers, state, now, preview, alive: () => false, started: none });
}

// One dispatch run at `now`: plan, then fire with `run` standing in for archon.
// `alive` says whether the processes of fires that are still going are alive,
// and `started` which run of the stage Archon began after a fire that printed nothing.
export function dispatch(made, given) {
  const { now, run = () => assert.fail("a stage was fired"), alive = () => false, started = none } = given;
  const { triggers, state, dir } = made;
  const seams = { triggers, state, now, pack: PACK, preview: idle, alive, started };
  const plan = JSON.parse(planCommand({ dir, repository: REPO }, seams));
  const fired = fireCommand({ dir, repository: REPO }, { state, now, run, alive, started });
  return { plan, fired, report: JSON.parse(reportCommand({ dir })) };
}

// The 10:00 run: it fires the stage, and Archon is still preparing the start
// when the run stops waiting. Returns the folder the fire goes on writing to.
export function fireThatIsStillPreparing(made) {
  const fire = join(made.state, "fires", "fire-1");
  const run = () => {
    mkdirSync(fire, { recursive: true });
    writeFileSync(join(fire, "stdout.txt"), "");
    return { running: true, stdout: "", stderr: "", dir: fire, pid: 4242 };
  };
  const out = dispatch(made, { now: TEN, run });
  assert.deepEqual(JSON.parse(out.fired).fired, [{ stage: "metrics", status: "preparing", run: null }]);
  return fire;
}
