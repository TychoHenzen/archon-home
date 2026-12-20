// Whether Archon started a stage's run from a fire that ended without printing
// anything. An empty answer is no proof of a refusal: on 2026-12-20 Archon
// started the daily review's run 30 minutes after its fire began, and the fire
// then ended with nothing printed. A refused fire starts no run, so a run of
// the stage's workflow in this checkout that began after the fire is the
// fire's own (dispatch-late.mjs). The same file reads what a late fire printed.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { answerOf } from "./dispatch-fire.mjs";
import { STAGES } from "./dispatch-stages.mjs";

// ASSUMPTION: the latest 100 runs of the checkout reach back to a fire that
// ended in the last day or two, as a dispatch run starts a handful of runs
// every 15 minutes at most. An older fire finds none and counts as refused.
const LISTED = 100;

// The runs `archon workflow runs` lists for the project of `cwd`, newest
// first. Throws when the listing fails, so a failed look is not read as no run.
export function listRuns(cwd = process.cwd(), run = spawnSync) {
  const result = run("archon", ["workflow", "runs", "--limit", String(LISTED), "--json"], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(String(result.stderr || result.error?.message || `exit ${result.status}`).trim());
  }
  const text = String(result.stdout);
  return JSON.parse(text.slice(text.indexOf("{"))).runs ?? [];
}

// The id of the first run of the stage's workflow that started after the fire
// (`fire.at`) and no later than `now`, when the dispatch read the fire's
// answer. Null when there is none, or when the runs cannot be listed.
export function startedAfter(fire, now, { list = listRuns } = {}) {
  const workflow = STAGES.find(({ name }) => name === fire.stage)?.workflow;
  const from = Date.parse(fire.at);
  try {
    const found = list()
      .filter((run) => run.workflow_name === workflow)
      .map((run) => ({ id: run.id, at: Date.parse(run.started_at) }))
      .filter((run) => run.at > from && run.at <= now)
      .sort((a, b) => a.at - b.at);
    return found[0]?.id ?? null;
  } catch {
    return null;
  }
}

const textOf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

// What the fire printed. A folder that is gone leaves no answer to read, which
// counts as a refusal, as a fire that ended without a receipt does.
export function readLateAnswer({ dir }) {
  const out = join(dir, "stdout.txt");
  if (!existsSync(out)) {
    return { status: "refused", run: null, reason: "the fire's output was gone, so its answer could not be read" };
  }
  const printed = { stdout: textOf(out), stderr: textOf(join(dir, "stderr.txt")) };
  return { ...answerOf(printed), silent: isSilent(printed) };
}

// A fire that printed no receipt and nothing on its error output. Archon can
// start the run all the same, so this is not yet a refusal (settleFires). One
// that printed an error stays a refusal, as does one whose folder is gone.
const isSilent = ({ stdout, stderr }) => !String(stdout).includes("{") && String(stderr).trim() === "";
