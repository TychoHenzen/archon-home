// The script nodes of pbi-dispatch: the run that starts a repository's stages.
// Each command reads the files and flags its node passes and prints JSON for
// the node's output_format. The decisions are dispatch-plan.mjs's, the starts
// dispatch-fire.mjs's and the stages and bindings dispatch-stages.mjs's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { fireDecisions } from "./dispatch-fire.mjs";
import { fireTime, hasStarted, keepRecord } from "./dispatch-record.mjs";
import { dropPreviews, planCommand } from "./dispatch-preview.mjs";
export { planCommand, previewPick } from "./dispatch-preview.mjs";
import { lookForRun } from "./dispatch-started.mjs";
import { stateDir } from "./dispatch-state.mjs";
import { repositoryOf } from "./repository.mjs";

const PLAN_FILE = "plan.json";
const FIRED_FILE = "fired.json";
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
