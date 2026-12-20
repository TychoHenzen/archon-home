// The answer of a fire that was still preparing when its dispatch run stopped
// waiting (dispatch-fire.mjs WAIT_MS). That fire goes on by itself and prints
// its receipt to a folder beside the record, which Archon cannot remove as it
// may a run's own folder. The record keeps where it writes (`fires`: { stage,
// at, dir, pid, before }), and the first run that finds the fire ended reads
// its answer as a timely one is read: admitted, queued or preparing keeps the start, and
// skipped or refused was never a start, so the stage goes back to `before`,
// the start before the fire, and fires again when it is due.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { answerOf, isLive } from "./dispatch-fire.mjs";
import { startedAfter } from "./dispatch-started.mjs";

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

// The start a new fire of `stage` goes back to when it is not a start: the
// stage's own record, or when an earlier fire is still unanswered, the start
// that one went back to.
export function startBefore(state, stage) {
  const mine = (state.fires ?? []).filter((fire) => fire.stage === stage);
  return mine.length > 0 ? mine.at(-1).before : state.stages[stage];
}

// The record's fires with the one just fired, when Archon has not answered it.
export function withFire(state, { stage, at, pending }) {
  if (!pending) {
    return state.fires ?? [];
  }
  const before = startBefore(state, stage);
  return [...(state.fires ?? []), { stage, at, dir: pending.dir, pid: pending.pid, before }];
}

const isStart = ({ status }) => ["admitted", "queued", "preparing"].includes(status);

// An admitted or queued fire stays a start: the stage's record takes its run
// when the fire is the newest start, and the fires of the stage after it go
// back to it and not to what was before.
function keepStart({ stages, fires }, fire, answer) {
  const start = { at: fire.at, run: answer.run };
  const later = (one) => one.stage === fire.stage && one.at > fire.at;
  const kept = stages[fire.stage]?.at === fire.at ? { ...stages, [fire.stage]: start } : stages;
  return { stages: kept, fires: fires.map((one) => (later(one) ? { ...one, before: start } : one)) };
}

// A skipped or refused fire was never a start. When it is the stage's newest
// one, the record goes back to an older fire still unanswered, or else to the
// start before this one, or to none.
function takeBack({ stages, fires }, fire) {
  if (stages[fire.stage]?.at !== fire.at) {
    return { stages, fires };
  }
  const older = fires.filter((one) => one.stage === fire.stage).at(-1);
  const back = older ? { at: older.at, run: null } : fire.before;
  const others = Object.entries(stages).filter(([name]) => name !== fire.stage);
  return { stages: Object.fromEntries(back ? [...others, [fire.stage, back]] : others), fires };
}

// A silent fire is a start when Archon began a run of the stage's workflow
// after it, and then the run is the fire's. Any other answer is read as it is.
function keptIfStarted(fire, answer, find) {
  const run = answer.silent ? find() : null;
  return run ? { status: "admitted", run, reason: "" } : answer;
}

// Applies one ended fire's answer to the stage records and the fires left.
function apply({ stages, fires }, ended, answer) {
  const fire = fires.find((one) => one.dir === ended.dir);
  const left = { stages, fires: fires.filter((one) => one.dir !== ended.dir) };
  return isStart(answer) ? keepStart(left, fire, answer) : takeBack(left, fire);
}

// Reads every fire of the record whose process has ended. Returns the record
// without them, what each one answered (`late`, in the order they were fired)
// and the folders to delete once the new record is saved (`ended`). Nothing
// is written or deleted here, so a dry run can look. `alive` and `read` are
// the tests' seams.
export function settleFires(state, seams = {}) {
  const { alive = isLive, read = readLateAnswer, started = startedAfter, now = Date.now() } = seams;
  const ended = [];
  const late = [];
  let kept = { stages: state.stages, fires: state.fires ?? [] };
  for (const fire of [...kept.fires]) {
    if (!alive(fire.pid)) {
      const answer = keptIfStarted(fire, read(fire), () => started(fire, now));
      kept = apply(kept, fire, answer);
      ended.push(fire.dir);
      late.push({ stage: fire.stage, at: fire.at, status: answer.status, run: answer.run, reason: answer.reason });
    }
  }
  return { state: { stages: kept.stages, ...(kept.fires.length > 0 ? { fires: kept.fires } : {}) }, late, ended };
}

// Deletes the folders of fires whose answer the record now holds.
export function forgetFires(dirs) {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
}
