// The script nodes of pbi-dispatch: the run that starts a repository's stages.
// Each command reads the files and flags its node passes and prints JSON for
// the node's output_format. The decisions are dispatch-plan.mjs's, the starts
// dispatch-fire.mjs's and the stages and bindings dispatch-stages.mjs's.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { fireDecisions } from "./dispatch-fire.mjs";
import { planStages } from "./dispatch-plan.mjs";
import { readState, stateDir, writeState } from "./dispatch-state.mjs";
import { chosenStages, inputOf, stageBindings, triggersFolder } from "./dispatch-stages.mjs";
import { repositoryOf } from "./repository.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
const PLAN_FILE = "plan.json";
const FIRED_FILE = "fired.json";
// A pick that reads the whole Project stops at 8 minutes (deadline.mjs), so a
// preview that runs longer than that is stuck, and the stage decides.
const PREVIEW_MS = 9 * 60_000;

const folderOf = (dir) => join(dir, "dispatch");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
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

// Decides the run's stages and saves the plan for fire. `seams` are the tests':
// the triggers and record folders, the clock and the preview.
export function planCommand({ dir, repository, stages = "" }, seams = {}) {
  const { triggers = triggersFolder(), state = stateDir(), now = Date.now(), pack = PACK } = seams;
  const { preview = (stage) => previewPick(stage, { repository, dir, pack }) } = seams;
  const found = chosenStages(stageBindings(triggers, process.cwd()), stages);
  if (found.length === 0) {
    throw new Error(`no binding in ${triggers} starts a stage from ${process.cwd()}`);
  }
  const plan = planStages({ stages: found, state: readState(state, repository), now, preview });
  mkdirSync(folderOf(dir), { recursive: true });
  writeJson(join(folderOf(dir), PLAN_FILE), { repository, ...plan });
  const listed = plan.decisions.filter(({ action }) => action === "fire").map(({ stage }) => stage);
  const reason = plan.decisions.map(({ stage, action, reason: why }) => `${stage} ${action}: ${why}`).join("; ");
  return JSON.stringify({ fire: listed, reason });
}

// What the record keeps after a run: the first sight of an interval stage and
// the start of each stage a run was admitted for.
function recorded(state, { remember, fired }, at) {
  const stages = { ...state.stages };
  for (const name of remember) {
    stages[name] = { at };
  }
  for (const { stage, status, run } of fired) {
    if (status === "admitted" || status === "queued") {
      stages[stage] = { at, run };
    }
  }
  return { stages };
}

// Starts the planned stages and keeps the record. A run with --dry-run=true
// starts nothing and keeps nothing. A refused stage fails the node, after the
// stages that could start have started, so the owner sees the refusal in the
// run's log and in daily-review's list of failed runs.
export function fireCommand({ dir, repository, "dry-run": dry = "false" }, seams = {}) {
  const { state = stateDir(), now = Date.now(), run } = seams;
  const plan = readJson(join(folderOf(dir), PLAN_FILE));
  const dryRun = flagOption(dry, "dry_run");
  const fired = dryRun ? [] : fireDecisions(plan.decisions, { cwd: process.cwd(), run });
  if (!dryRun) {
    const at = new Date(now).toISOString();
    writeState(state, repository, recorded(readState(state, repository), { remember: plan.remember, fired }, at));
  }
  writeJson(join(folderOf(dir), FIRED_FILE), { dryRun, fired });
  const refused = fired.filter(({ status }) => status === "refused");
  const out = JSON.stringify({ fired: fired.map(({ stage, status, run: id }) => ({ stage, status, run: id })) });
  if (refused.length === 0) {
    return out;
  }
  const said = refused.map(({ stage, reason }) => `${stage} was refused: ${reason}`).join("; ");
  return { out, code: 1, err: said };
}

// The run's verdict, in the shape daily-review reads from a queue's report:
// `roots` is always empty, because a dispatch run holds no root, and `state`
// is "started" when a stage got a run and "idle" when none did.
export function reportCommand({ dir }) {
  const plan = existsSync(join(folderOf(dir), PLAN_FILE)) ? readJson(join(folderOf(dir), PLAN_FILE)) : null;
  const fired = existsSync(join(folderOf(dir), FIRED_FILE)) ? readJson(join(folderOf(dir), FIRED_FILE)) : null;
  if (!plan) {
    const reason = "the run planned nothing; its log says why";
    return JSON.stringify({ state: "idle", issue: null, reason, roots: [] });
  }
  const started = (fired?.fired ?? []).filter(({ status }) => status === "admitted" || status === "queued");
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
