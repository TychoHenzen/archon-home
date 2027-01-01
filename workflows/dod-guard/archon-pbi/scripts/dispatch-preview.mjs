// Dispatch's preview boundary: read-only queue picks, their disposable
// snapshot folders, and the bounded maintenance call that can reuse one.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { retryIfDeferred } from "./dispatch-retry-launch.mjs";
import { chosenStages, inputOf, stageBindings, triggersFolder } from "./dispatch-stages.mjs";
import { settleFires } from "./dispatch-late.mjs";
import { planStages } from "./dispatch-plan.mjs";
import { shortOfRoom } from "./dispatch-room.mjs";
import { readState, stateDir } from "./dispatch-state.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
const folderOf = (dir) => join(dir, "dispatch");
const PREVIEW_MS = 9 * 60_000;
const PLAN_FILE = "plan.json";
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// A stage's own pick, run with --pick-only=true in the stage's own folder, as
// its tick runs it. Throws when the pick fails, which the plan reads as "let the
// stage decide". `run` is the tests' seam.
export function previewPick(stage, { repository, dir, pack = PACK, run = spawnSync }) {
  const where = join(folderOf(dir), stage.name);
  mkdirSync(where, { recursive: true });
  const args = [
    join(pack, "archon-pbi", "scripts", "pbi.mjs"),
    "pick",
    `--queue=${stage.name}`,
    `--workflow=${stage.workflow}`,
    `--repository=${repository}`,
    `--dir=${where}`,
    "--pick-only=true",
    `--flow=${stage.inputs.flow ?? "plan"}`,
    `--registry=${join(where, "plugins.json")}`,
  ];
  if (stage.limit) {
    args.push(`--${stage.limit.replace("_", "-")}=${inputOf(stage, stage.limit, pack)}`);
  }
  const result = run(process.execPath, args, { cwd: process.cwd(), encoding: "utf8", timeout: PREVIEW_MS });
  if (result.status !== 0) {
    const said = String(result.stderr || result.error?.message || `exit ${result.status}`).trim();
    throw new Error(said.split(/\r?\n/u).at(-1));
  }
  return JSON.parse(result.stdout);
}

// Each preview pick leaves the Project snapshots it took in a folder of its own,
// about a megabyte or more each. The independent retry sweep can reuse the
// refine preview; the stage's tick takes
// its own. The run drops them as a queue's tick drops its own idle snapshots
// (pbi-report.mjs dropIdle), so a fire every 15 minutes does not fill the disk.
export function dropPreviews(dir) {
  const root = folderOf(dir);
  if (!existsSync(root)) {
    return;
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      rmSync(join(root, entry.name), { recursive: true, force: true });
    }
  }
}

// The plan of a run on a machine short of memory or disk: it starts nothing,
// reads nothing and remembers nothing, so the next run decides afresh.
const heldPlan = (stages, reason) => ({
  decisions: stages.map(({ name, id, file }) => ({ stage: name, id, file, action: "skip", reason })),
  remember: [],
});

// Decides the run's stages and saves the plan for fire. The stages are decided
// as the fires that earlier runs left have answered, but the plan changes
// nothing of the record: the fire node settles them (fireCommand), so a plan
// node that stops half way loses no answer. `seams` are the tests': the
// triggers and record folders, the clock, the preview and the check that a
// fire's process is still going.
export function planCommand({ dir, repository, stages = "", "dry-run": dry = "false" }, seams = {}) {
  const { triggers = triggersFolder(), state = stateDir(), now = Date.now(), pack = PACK, alive, started } = seams;
  const { preview = (stage) => previewPick(stage, { repository, dir, pack }) } = seams;
  const found = chosenStages(stageBindings(triggers, process.cwd()), stages);
  if (found.length === 0) {
    throw new Error(`no binding in ${triggers} starts a stage from ${process.cwd()}`);
  }
  let plan;
  try {
    const short = shortOfRoom(dir);
    const settled = settleFires(readState(state, repository), { alive, started, now });
    plan = short ? heldPlan(found, short) : planStages({ stages: found, state: settled.state, now, preview });
    retryIfDeferred(plan, { dry, dir, repository, pack }, seams.retry);
  } finally {
    dropPreviews(dir);
  }
  mkdirSync(folderOf(dir), { recursive: true });
  writeJson(join(folderOf(dir), PLAN_FILE), { repository, at: new Date(now).toISOString(), ...plan });
  const listed = plan.decisions.filter(({ action }) => action === "fire").map(({ stage }) => stage);
  const reason = plan.decisions.map(({ stage, action, reason: why }) => `${stage} ${action}: ${why}`).join("; ");
  return JSON.stringify({ fire: listed, reason });
}
