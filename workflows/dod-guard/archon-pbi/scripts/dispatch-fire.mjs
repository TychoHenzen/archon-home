// Starts a stage through its trigger binding, as the binding's own timer does,
// and reads what Archon recorded.
//
// `archon trigger fire` exits 0 even when it refuses the start, so the exit
// code proves nothing: only the receipt it prints says whether a run was
// admitted. A binding whose capacity was changed after its first use, for
// one, is refused at every fire and still comes back "matched" with the
// refusal inside.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

// Archon prepares the run's checkout before it answers, which took 17 seconds
// for an idle queue on 2026-12-15 and up to 40 minutes on 2026-12-17. This is
// how long the dispatch run waits for the answer, not how long Archon gets.
const WAIT_MS = 3 * 60_000;
const POLL_MS = 250;

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function isLive(pid) {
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
// by hand. Its output goes to files in `logs`, which outlive this process.
export function runToEnd(command, args, { cwd, waitMs, logs = tmpdir() }) {
  const dir = mkdtempSync(join(logs, "fire-"));
  const files = ["stdout.txt", "stderr.txt"].map((name) => join(dir, name));
  const handles = files.map((file) => openSync(file, "w"));
  const child = spawn(command, args, { cwd, detached: true, windowsHide: true, stdio: ["ignore", ...handles] });
  handles.forEach((handle) => closeSync(handle));
  child.on("error", () => {}); // a missing pid below already reports it
  child.unref();
  if (!child.pid) {
    return { running: false, stdout: "", stderr: `${command} could not be started` };
  }
  const end = Date.now() + waitMs;
  while (isLive(child.pid) && Date.now() < end) {
    sleep(POLL_MS);
  }
  const [stdout, stderr] = files.map((file) => readFileSync(file, "utf8"));
  return { running: isLive(child.pid), stdout, stderr };
}

const refused = (reason) => ({ status: "refused", run: null, reason });

function receiptIn(stdout) {
  const start = String(stdout).indexOf("{");
  return start < 0 ? null : JSON.parse(String(stdout).slice(start));
}

// What one receipt says: { status, run, reason }, where status is "admitted"
// (a run started), "queued" (it waits for the binding's resource), "skipped"
// (the binding's overlap rule found a run of it still live) or "refused".
// fireBinding adds "preparing": Archon had not answered yet and is still at it.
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
  if (one.status !== "complete" || one.error || one.forgeRefusal) {
    const why = one.error ?? one.forgeRefusal ?? `the binding's status is ${one.status}`;
    return refused(typeof why === "string" ? why : JSON.stringify(why));
  }
  const run = one.disposition?.runId ?? null;
  if (["admitted", "queued", "skipped"].includes(one.requestStatus)) {
    return { status: one.requestStatus, run, reason: "" };
  }
  return refused(`the request's status is ${one.requestStatus}`);
}

// Fires `file` from the checkout `cwd`. `--no-item` keeps the new run off the
// item of the run that fires it, as the timer's own fire has no item. `run`
// is the tests' seam.
export function fireBinding({ file, cwd }, { run = runToEnd, logs } = {}) {
  const result = run("archon", ["trigger", "fire", "--binding", file, "--no-item"], {
    cwd,
    waitMs: WAIT_MS,
    logs,
  });
  if (result.running) {
    return { status: "preparing", run: null, reason: "" };
  }
  if (!String(result.stdout).includes("{")) {
    const said = String(result.stderr || "it printed nothing").trim();
    return refused(`archon trigger fire failed: ${said.split(/\r?\n/u)[0]}`);
  }
  return readReceipt(result.stdout);
}

// Fires every decision that says fire, in order. A refused stage does not stop
// the stages after it: they are other queues' work.
export function fireDecisions(decisions, { cwd, run, logs }) {
  return decisions
    .filter(({ action }) => action === "fire")
    .map(({ stage, id, file }) => ({ stage, id, ...fireBinding({ file, cwd }, { run, logs }) }));
}
