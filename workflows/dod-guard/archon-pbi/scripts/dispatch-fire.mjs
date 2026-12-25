// Starts a stage through its trigger binding, as the binding's own timer does,
// and reads what Archon recorded.
//
// `archon trigger fire` exits 0 even when it refuses the start, so the exit
// code proves nothing: only the receipt it prints says whether a run was
// admitted. A binding whose capacity was changed after its first use, for
// one, is refused at every fire and still comes back "matched" with the
// refusal inside.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

// Archon prepares the run's checkout before it answers, which took 17 seconds
// for an idle queue on 2026-12-15 and up to 40 minutes on 2026-12-17. This is
// how long the dispatch run waits for the answer, not how long Archon gets.
const WAIT_MS = 3 * 60_000;
const POLL_MS = 250;

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function isLive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Runs `command` as a process of its own and waits up to `waitMs` for it to
// end. One that takes longer is left to finish: a fire killed while it
// prepares leaves a start Archon counts as under way until someone resets it
// by hand. Its output goes to files in a folder of its own in `logs`, which
// outlive this process, and `dir` and `pid` name them so that a later run can
// read the answer of a fire that was still going.
export function runToEnd(command, args, { cwd, waitMs, logs = tmpdir() }) {
  mkdirSync(logs, { recursive: true });
  const dir = mkdtempSync(join(logs, "fire-"));
  const files = ["stdout.txt", "stderr.txt"].map((name) => join(dir, name));
  const handles = files.map((file) => openSync(file, "w"));
  const child = spawn(command, args, { cwd, detached: true, windowsHide: true, stdio: ["ignore", ...handles] });
  handles.forEach((handle) => closeSync(handle));
  child.on("error", () => {}); // a missing pid below already reports it
  child.unref();
  if (!child.pid) {
    return { running: false, stdout: "", stderr: `${command} could not be started`, dir };
  }
  const end = Date.now() + waitMs;
  while (isLive(child.pid) && Date.now() < end) {
    sleep(POLL_MS);
  }
  const [stdout, stderr] = files.map((file) => readFileSync(file, "utf8"));
  return { running: isLive(child.pid), stdout, stderr, dir, pid: child.pid };
}

const refused = (reason) => ({ status: "refused", run: null, reason });

function receiptIn(stdout) {
  const start = String(stdout).indexOf("{");
  return start < 0 ? null : JSON.parse(String(stdout).slice(start));
}

// What one receipt says: { status, run, reason }, where status is "admitted"
// (a run started), "queued" (it waits for the binding's resource), "skipped"
// (the binding's overlap rule found a run of it still live) or "refused".
// "preparing": Archon is still getting the run ready and has named none. A fire
// that has not answered yet is "preparing" too (fireBinding).
export function readReceipt(stdout) {
  let receipt;
  try {
    receipt = receiptIn(stdout);
  } catch {
    receipt = null;
  }
  const one = receipt?.bindings?.[0];
  if (!receipt) {
    return refused("Archon printed no receipt that could be read");
  }
  if (receipt.outcome !== "matched" || !one) {
    return refused(`the receipt's outcome is ${receipt.outcome}${receipt.reason ? `: ${receipt.reason}` : ""}`);
  }
  if (one.error || one.forgeRefusal || !["complete", "preparing"].includes(one.status)) {
    const why = one.error ?? one.forgeRefusal ?? `the binding's status is ${one.status}`;
    return refused(typeof why === "string" ? why : JSON.stringify(why));
  }
  // Archon answered while it was still getting this fire's own run ready (its
  // record of the starts on 2026-12-20 shows the run beginning minutes after
  // such an answer), so the stage started and Archon has not named the run yet.
  if (one.status === "preparing") {
    return { status: "preparing", run: null, reason: "" };
  }
  const run = one.disposition?.runId ?? null;
  if (["admitted", "queued", "skipped"].includes(one.requestStatus)) {
    return { status: one.requestStatus, run, reason: "" };
  }
  return refused(`the request's status is ${one.requestStatus}`);
}

// Whether a line of stderr is one of Archon's own log records below the error
// level (50), such as the warning it writes while its database is busy:
// {"level":40,"module":"db.sqlite","code":"SQLITE_BUSY","msg":"db.sqlite_busy_waiting"}.
// It says nothing of whether the fire worked.
function isWarning(line) {
  try {
    const level = JSON.parse(line)?.level;
    return typeof level === "number" && level < 50;
  } catch {
    return false;
  }
}

// The lines of stderr that can name why a fire failed: everything but Archon's
// log records below the error level.
const errorLines = (stderr) =>
  String(stderr)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !isWarning(line));

// A fire that printed no receipt and no error line, though it may have printed
// warnings. Archon can start the run all the same, so this is not yet a
// refusal (dispatch-started.mjs lookForRun).
export const isSilent = ({ stdout, stderr }) => !String(stdout).includes("{") && errorLines(stderr).length === 0;

// What a fire that has ended answered, from what it printed: a receipt is read
// as it is, and anything else is a refusal that quotes the first error line of
// its stderr, since `archon trigger fire` prints no receipt when it fails. A
// warning before that line is not quoted, and a fire with no error line says
// so.
export function answerOf({ stdout, stderr }) {
  if (!String(stdout).includes("{")) {
    const said = errorLines(stderr)[0] ?? "Archon printed no receipt and no error line";
    return refused(`archon trigger fire failed: ${said}`);
  }
  return readReceipt(stdout);
}

// Fires `file` from the checkout `cwd`. `--no-item` keeps the new run off the
// item of the run that fires it, as the timer's own fire has no item. `run`
// is the tests' seam. A fire that has not answered yet says where it goes on
// writing its output (`pending`), for the run that finds the answer later
// (dispatch-late.mjs). One that answered in time has no more use for its folder,
// unless it is silent: that one is marked `silent` and keeps its folder as
// `kept` until the look for a run it started is done (lookForRun).
export function fireBinding({ file, cwd, id }, { run = runToEnd, logs } = {}) {
  const result = run("archon", ["trigger", "fire", "--binding", file, "--no-item"], {
    cwd,
    waitMs: WAIT_MS,
    logs,
  });
  if (result.running) {
    const pending = result.dir ? { pending: { dir: result.dir, pid: result.pid } } : {};
    return { status: "preparing", run: null, reason: "", ...pending };
  }
  if (isSilent(result)) {
    const kept = result.dir ? { kept: { dir: result.dir, pid: result.pid } } : {};
    return { ...answerOf(result), id, silent: true, ...kept };
  }
  if (result.dir) {
    rmSync(result.dir, { recursive: true, force: true });
  }
  return answerOf(result);
}

// Fires every decision that says fire, in order. A refused stage does not stop
// the stages after it: they are other queues' work.
export function fireDecisions(decisions, { cwd, run, logs }) {
  return decisions
    .filter(({ action }) => action === "fire")
    .map(({ stage, id, file }) => ({ stage, id, ...fireBinding({ file, cwd, id }, { run, logs }) }));
}
