// The script nodes of pbi-dispatch: the run that starts a repository's stages.
// Each command reads the files and flags its node passes and prints JSON for
// the node's output_format. The decisions are dispatch-plan.mjs's, the starts
// dispatch-fire.mjs's and the stages and bindings dispatch-stages.mjs's.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { fireDecisions } from "./dispatch-fire.mjs";
import { forgetFires, settleFires, withFire } from "./dispatch-late.mjs";
import { planStages } from "./dispatch-plan.mjs";
import { shortOfRoom } from "./dispatch-room.mjs";
import { lookForRun } from "./dispatch-started.mjs";
import { readState, stateDir, writeState } from "./dispatch-state.mjs";
import { chosenStages, inputOf, stageBindings, triggersFolder } from "./dispatch-stages.mjs";
import { repositoryOf } from "./repository.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
const PLAN_FILE = "plan.json";
const FIRED_FILE = "fired.json";
// A pick that reads the whole Project stops at 8 minutes (deadline.mjs), so a
// preview that runs longer than that is stuck, and the stage decides.
const PREVIEW_MS = 9 * 60_000;
const LATE = "after that run had stopped waiting for its answer";

const folderOf = (dir) => join(dir, "dispatch");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readIfThere = (path) => (existsSync(path) ? readJson(path) : null);
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// The checks every dispatch run makes before it reads anything: the checkout
// belongs to a GitHub repository the token can read. The run builds no
// worktree and changes nothing in the checkout, as a queue's tick does not.
export function preflightCommand({ dir }, { repositoryFor = repositoryOf } = {}) {
  const repository = waitOutOutage(() => repositoryFor(process.cwd()));
  mkdirSync(folderOf(dir), { recursive: true });
  return JSON.stringify({ repository });
}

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
// about a megabyte or more each, and nothing reads them: the stage's tick takes
// its own. The run drops them as a queue's tick drops its own idle snapshots
// (pbi-report.mjs dropIdle), so a fire every 15 minutes does not fill the disk.
function dropPreviews(dir) {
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
export function planCommand({ dir, repository, stages = "" }, seams = {}) {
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
  } finally {
    dropPreviews(dir);
  }
  mkdirSync(folderOf(dir), { recursive: true });
  writeJson(join(folderOf(dir), PLAN_FILE), { repository, at: new Date(now).toISOString(), ...plan });
  const listed = plan.decisions.filter(({ action }) => action === "fire").map(({ stage }) => stage);
  const reason = plan.decisions.map(({ stage, action, reason: why }) => `${stage} ${action}: ${why}`).join("; ");
  return JSON.stringify({ fire: listed, reason });
}

// A stage Archon is still preparing counts as started: its fire goes on after
// this run, and starting the stage again next time would add a second one.
const hasStarted = ({ status }) => ["admitted", "queued", "preparing"].includes(status);

// What the record keeps after a run: the first sight of an interval stage, the
// start of each stage a run was admitted for, and where each fire that Archon
// is still preparing goes on writing its answer (dispatch-late.mjs).
function recorded(state, { remember, fired }, at) {
  const stages = { ...state.stages };
  for (const name of remember) {
    stages[name] = { at };
  }
  let fires = state.fires ?? [];
  for (const { stage, id, run, pending } of fired.filter(hasStarted)) {
    fires = withFire({ stages: state.stages, fires }, { stage, id, at, pending });
    stages[stage] = { at, run };
  }
  return { stages, ...(fires.length > 0 ? { fires } : {}) };
}

// When the run's fire began: the time the plan was made, so a queue's heartbeat
// does not slip by what the previews took. The record keeps it as the start,
// and the look for a run Archon began after the fire starts from it.
const fireTime = (plan, now) => plan.at ?? new Date(now).toISOString();

// Saves the record of what this run started, and says why when it cannot: a
// record never saved leaves every interval stage waiting for good. The same
// save settles the earlier runs' fires (dispatch-late.mjs), deleting their
// folders only after it, so a node that stops before it loses no answer.
function keepRecord({ state, repository, plan, fired, now, alive, started }) {
  const at = fireTime(plan, now);
  const settled = settleFires(readState(state, repository), { alive, started, now });
  try {
    writeState(state, repository, recorded(settled.state, { remember: plan.remember, fired }, at));
  } catch (error) {
    const why = `the record of what it started could not be saved (${error.message})`;
    return { unsaved: `${why}, so the interval stages never start`, late: settled.late };
  }
  forgetFires(settled.ended);
  return { unsaved: "", late: settled.late };
}

// Starts the planned stages and keeps the record. A run with --dry-run=true
// starts nothing, keeps nothing and reads no late answer. A refused stage, a
// refusal that Archon answered after an earlier run stopped waiting for it, or
// a record that cannot be saved, fails the node after the stages that could
// start have started, so the owner sees it in the run's log and in
// daily-review's list of failed runs.
export function fireCommand({ dir, repository, "dry-run": dry = "false" }, seams = {}) {
  const { state = stateDir(), now = Date.now(), run, alive, started } = seams;
  const plan = readJson(join(folderOf(dir), PLAN_FILE));
  const dryRun = flagOption(dry, "dry_run");
  // The run folder itself, because report empties the folder the plan is in while
  // a slow fire may still be writing its output.
  // The fires write beside the record and not in the run's folder, because the
  // run that finds a slow fire's answer is a later one (dispatch-late.mjs).
  const fires = dryRun ? [] : fireDecisions(plan.decisions, { cwd: process.cwd(), run, logs: join(state, "fires") });
  // A fire that answered with no receipt and no error line may still have
  // started its stage, so it gets the look for a run that a late one gets.
  const look = { at: fireTime(plan, now), now: () => seams.now ?? Date.now(), started };
  const fired = fires.map((one) => lookForRun(one, look));
  const kept = dryRun ? { unsaved: "", late: [] } : keepRecord({ state, repository, plan, fired, now, alive, started });
  const { unsaved } = kept;
  writeJson(join(folderOf(dir), FIRED_FILE), { dryRun, fired });
  const refused = fired.filter(({ status }) => status === "refused");
  const out = JSON.stringify({ fired: fired.map(({ stage, status, run: id }) => ({ stage, status, run: id })) });
  const lateRefusals = kept.late
    .filter(({ status }) => status === "refused")
    .map(({ stage, at, reason }) => `${stage}: Archon refused the start the run of ${at} fired, ${LATE}: ${reason}`);
  const refusals = refused.map(({ stage, reason }) => `${stage} was refused: ${reason}`);
  const problems = [...refusals, ...lateRefusals, unsaved].filter(Boolean);
  return problems.length === 0 ? out : { out, code: 1, err: problems.join("; ") };
}

// The run's verdict, in the shape daily-review reads from a queue's report:
// `roots` is always empty, because a dispatch run holds no root, and `state`
// is "started" when a stage got a run and "idle" when none did.
export function reportCommand({ dir }) {
  dropPreviews(dir);
  const plan = readIfThere(join(folderOf(dir), PLAN_FILE));
  const fired = readIfThere(join(folderOf(dir), FIRED_FILE));
  if (!plan) {
    const reason = "the run planned nothing; its log says why";
    return JSON.stringify({ state: "idle", issue: null, reason, roots: [] });
  }
  const started = (fired?.fired ?? []).filter(hasStarted);
  const said = plan.decisions.map(({ stage, action, reason }) => `${stage} ${action}: ${reason}`).join("; ");
  const state = started.length > 0 ? "started" : "idle";
  const first = started.length > 0 ? `started ${started.map(({ stage }) => stage).join(", ")}` : "started no stage";
  return JSON.stringify({ state, issue: null, reason: `${first} (${said})`, roots: [] });
}

runCli({
  url: import.meta.url,
  name: "dispatch.mjs",
  commands: {
    preflight: preflightCommand,
    plan: planCommand,
    fire: fireCommand,
    report: reportCommand,
  },
});
