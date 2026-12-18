// The answer of a fire that was still preparing when its dispatch run stopped
// waiting (dispatch-fire.mjs WAIT_MS).
//
// That fire goes on by itself and prints its receipt to files in a folder of
// its own, so the dispatch run that fired it never reads the answer. The
// record keeps where the fire writes (`fires`: { stage, at, dir, pid, before })
// and the first run that finds the fire ended reads its answer as a timely
// one is read: admitted or queued keeps the start, and skipped or refused
// means the stage was never started, so its record goes back to `before`, the
// start before the fire, and the stage fires again when it is due.
//
// The folders live beside the record and not in a run's own folder, which
// Archon may have removed by the time the fire ends.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { answerOf, isLive } from "./dispatch-fire.mjs";

const textOf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

// What the fire printed. A folder that is gone leaves no answer to read, which
// counts as a refusal, as a fire that ended without a receipt does.
export function readLateAnswer({ dir }) {
  const out = join(dir, "stdout.txt");
  if (!existsSync(out)) {
    return { status: "refused", run: null, reason: "the fire's output was gone, so its answer could not be read" };
  }
  return answerOf({ stdout: textOf(out), stderr: textOf(join(dir, "stderr.txt")) });
}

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

const isStart = ({ status }) => ["admitted", "queued"].includes(status);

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
  const next = { ...stages };
  if (back) {
    next[fire.stage] = back;
  } else {
    delete next[fire.stage];
  }
  return { stages: next, fires };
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
export function settleFires(state, { alive = isLive, read = readLateAnswer } = {}) {
  const ended = [];
  const late = [];
  let kept = { stages: state.stages, fires: state.fires ?? [] };
  for (const fire of [...kept.fires]) {
    if (!alive(fire.pid)) {
      const answer = read(fire);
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
