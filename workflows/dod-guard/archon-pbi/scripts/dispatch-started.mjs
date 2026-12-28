// Resolves silent fires using Archon's durable receipt-to-run metadata.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { answerOf, isSilent } from "./dispatch-fire.mjs";
import { databasePath } from "./lost-starts.mjs";

// Archon's run metadata points back to the exact start receipt and binding.
// Finds the unique worker tied to this binding's receipt after its fire began.
export function startedAfter(fire, now, { path = databasePath() } = {}) {
  if (!fire.id) {
    return null;
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const matches = db
      .prepare(
        "SELECT w.id, w.started_at FROM remote_agent_start_receipts r " +
          "JOIN remote_agent_start_receipt_bindings b ON b.receipt_id = r.id " +
          "JOIN remote_agent_workflow_runs w " +
          "ON json_extract(w.metadata, '$.resource_start.receiptId') = r.id " +
          "AND json_extract(w.metadata, '$.resource_start.bindingId') = b.binding_id " +
          "WHERE b.binding_id = ? AND r.received_at >= ? AND r.received_at <= ?",
      )
      .all(fire.id, fire.at, new Date(now).toISOString())
      .filter(({ started_at: at }) => parseRunTime(at) > Date.parse(fire.at) && parseRunTime(at) <= now);
    return matches.length === 1 ? matches[0].id : null;
  } finally {
    db.close();
  }
}

const parseRunTime = (at) => Date.parse(/(?:Z|[+-]\d\d:\d\d)$/u.test(at) ? at : `${at.replace(" ", "T")}Z`);

const textOf = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

// A silent fire stays unresolved until its exact worker is identified. A
// failed lookup or no match does not prove that Archon refused the launch.
export function answerFor(fire, now, { read = readLateAnswer, started = startedAfter } = {}) {
  const answer = read(fire);
  if (!answer.silent) {
    return answer;
  }
  try {
    const run = started(fire, now);
    return run ? { status: "admitted", run, reason: "" } : null;
  } catch {
    return null;
  }
}

function pendingAnswer(answer, kept) {
  return kept
    ? { ...answer, status: "preparing", reason: "", pending: kept }
    : { ...answer, status: "preparing", reason: "" };
}

// What a fire that answered within the wait is, once it has been read
// (fireBinding): a silent one is a start when Archon began a run of the stage
// after the fire (`at`) and no later than `now()`, and then the run is the
// fire's. Any other answer is read as it is. When the look for the run fails,
// whether the fire started one is not known: the fire goes on as a fire that
// has not answered, in the folder it kept, and the next dispatch looks again
// (dispatch-late.mjs). The marks `silent` and `kept` end here.
export function lookForRun(fired, { at, now, started = startedAfter }) {
  const { silent, kept, ...answer } = fired;
  if (!silent) {
    return answer;
  }
  const forget = () => kept && rmSync(kept.dir, { recursive: true, force: true });
  try {
    const run = started({ stage: fired.stage, id: fired.id, at }, now());
    if (!run) {
      return pendingAnswer(answer, kept);
    }
    forget();
    return { ...answer, status: "admitted", run, reason: "" };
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

// A fire that printed no receipt and no error line stays unresolved. One that
// printed an error line stays a refusal, as does one whose folder is gone.
