// Starts a stage through its trigger binding, as the binding's own timer does,
// and reads what Archon recorded.
//
// `archon trigger fire` exits 0 even when it refuses the start, so the exit
// code proves nothing: only the receipt it prints says whether a run was
// admitted. A binding whose capacity was changed after its first use, for
// one, is refused at every fire and still comes back "matched" with the
// refusal inside.
import { spawnSync } from "node:child_process";

// Archon prepares the run's checkout before it answers, which took 17 seconds
// for an idle queue on 2026-12-15, so the limit leaves room for a slow git.
const FIRE_MS = 3 * 60_000;

const refused = (reason) => ({ status: "refused", run: null, reason });

function receiptIn(stdout) {
  const start = String(stdout).indexOf("{");
  return start < 0 ? null : JSON.parse(String(stdout).slice(start));
}

// What one receipt says: { status, run, reason }, where status is "admitted"
// (a run started), "queued" (it waits for the binding's resource), "skipped"
// (the binding's overlap rule found a run of it still live) or "refused".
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
export function fireBinding({ file, cwd }, { run = spawnSync } = {}) {
  const result = run("archon", ["trigger", "fire", "--binding", file, "--no-item"], {
    cwd,
    encoding: "utf8",
    timeout: FIRE_MS,
  });
  if (result.error || result.status !== 0) {
    const said = String(result.stderr || result.error?.message || `exit ${result.status}`).trim();
    return refused(`archon trigger fire failed: ${said.split(/\r?\n/u)[0]}`);
  }
  return readReceipt(result.stdout);
}

// Fires every decision that says fire, in order. A refused stage does not stop
// the stages after it: they are other queues' work.
export function fireDecisions(decisions, { cwd, run }) {
  return decisions
    .filter(({ action }) => action === "fire")
    .map(({ stage, id, file }) => ({ stage, id, ...fireBinding({ file, cwd }, { run }) }));
}
