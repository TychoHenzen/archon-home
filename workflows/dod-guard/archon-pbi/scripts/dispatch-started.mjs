// Whether Archon started a stage's run from a fire that ended without printing
// a receipt or an error line. An empty answer is no proof of a refusal: on
// 2026-12-20 Archon started the daily review's run 30 minutes after its fire
// began, and the fire then ended with nothing printed. On 2026-12-21 the same
// happened to fires that printed only Archon's database-busy warning. A
// refused fire starts no run, so a run of
// the stage's workflow in this checkout that began after the fire is the
// fire's own (dispatch-late.mjs). The same file reads what a late fire printed.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { runsOf } from "./ask.mjs";
import { answerOf, isSilent } from "./dispatch-fire.mjs";
import { STAGES } from "./dispatch-stages.mjs";

// ASSUMPTION: the latest 100 runs of the checkout reach back to a fire that
// ended in the last day or two, as a dispatch run starts a handful of runs
// every 15 minutes at most. An older fire finds none and counts as refused.
const LISTED = 100;
// A listing that takes longer than this is stuck, and counts as a failed look.
const LIST_MS = 60_000;

// The runs `archon workflow runs` lists for the project of `cwd`, newest
// first. Throws when the listing fails, exits non-zero, times out, prints bad
// JSON or answers {"ok": false}, so a failed look is not read as no run.
export function listRuns(cwd = process.cwd(), run = spawnSync) {
  const args = ["workflow", "runs", "--limit", String(LISTED), "--json"];
  const result = run("archon", args, { cwd, encoding: "utf8", timeout: LIST_MS });
  if (result.status !== 0) {
    throw new Error(String(result.stderr || result.error?.message || `exit ${result.status}`).trim());
  }
  const text = String(result.stdout);
  return runsOf(text.slice(text.indexOf("{")));
}

// The id of the first run of the stage's workflow that started after the fire
// (`fire.at`) and no later than `now`, when the dispatch read the fire's
// answer. Null when there is none. Throws when the runs cannot be listed,
// which settleFires reads as "not yet known" and not as "none".
export function startedAfter(fire, now, { list = listRuns } = {}) {
  const workflow = STAGES.find(({ name }) => name === fire.stage)?.workflow;
  const from = Date.parse(fire.at);
  const found = list()
    .filter((run) => run.workflow_name === workflow)
    .map((run) => ({ id: run.id, at: Date.parse(run.started_at) }))
    .filter((run) => run.at > from && run.at <= now)
    .sort((a, b) => a.at - b.at);
  return found[0]?.id ?? null;
}

const textOf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

// What an ended fire answered. A silent fire is a start when Archon began a
// run of the stage's workflow after it, and then the run is the fire's. Any
// other answer is read as it is. Null when the look for the run failed: whether
// the fire started one is not known, so the fire is not answered yet and the
// next dispatch looks again.
export function answerFor(fire, now, { read = readLateAnswer, started = startedAfter } = {}) {
  const answer = read(fire);
  if (!answer.silent) {
    return answer;
  }
  try {
    const run = started(fire, now);
    return run ? { status: "admitted", run, reason: "" } : answer;
  } catch {
    return null;
  }
}

// What a fire that answered within the wait is, once it has been read
// (fireBinding): a silent one is a start when Archon began a run of the stage
// after the fire (`at`) and no later than `now()`, and then the run is the
// fire's. Any other answer is read as it is. When the look for the run fails,
// whether the fire started one is not known: the fire goes on as a fire that
// has not answered, in the folder it kept, and the next dispatch looks again
// (dispatch-late.mjs). Without a folder to look in later it stays refused. The
// marks `silent` and `kept` end here.
export function lookForRun(fired, { at, now, started = startedAfter }) {
  const { silent, kept, ...answer } = fired;
  if (!silent) {
    return answer;
  }
  const forget = () => kept && rmSync(kept.dir, { recursive: true, force: true });
  try {
    const run = started({ stage: fired.stage, at }, now());
    forget();
    return run ? { ...answer, status: "admitted", run, reason: "" } : answer;
  } catch {
    return kept ? { ...answer, status: "preparing", reason: "", pending: kept } : answer;
  }
}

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

// A fire that printed no receipt and no error line is not yet a refusal
// (isSilent, settleFires). One that printed an error line stays a refusal, as
// does one whose folder is gone.
