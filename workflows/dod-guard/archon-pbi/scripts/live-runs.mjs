// Asking Archon for its list of live workflow runs, and what each way the
// status command can end says (SilentStatus and the errors around it).
import { spawnSync } from "node:child_process";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";

// A status command that printed nothing, whether it failed or exited 0: a
// queue's tick goes busy on it (busyReason below), and the next tick lists the
// runs again. A failure that printed a message, text that is not JSON and
// Archon's own refusal are plain Errors and fail the run.
export class SilentStatus extends Error {}

const STATUS = "archon workflow status";

const endedAs = ({ status, signal }) => (signal ? `was stopped by ${signal}` : `ended with exit code ${status}`);
// What the command printed: its stderr, else its stdout, with blank text as nothing.
const printed = ({ stderr, stdout }) => [stderr, stdout].map((text) => (text ?? "").trim()).find(Boolean) ?? "";

// How the status command failed, as an error, or null when it succeeded. The
// message names its exit code or the signal that stopped it, and what it printed.
function statusFailure(result) {
  if (result.error) {
    return new Error(`${STATUS} could not be started: ${result.error.message}`);
  }
  if (!result.signal && result.status === 0) {
    return null;
  }
  const how = `${STATUS} ${endedAs(result)}`;
  const said = printed(result);
  return said === "" ? new SilentStatus(`${how} and printed nothing`) : new Error(`${how}: ${said}`);
}

// The run list in the reply of a status command that exited 0. Blank output is
// SilentStatus; text that is not JSON and Archon's {"ok": false, "error"} are
// read by archonJson, which Archon's other readers share (archon-shared).
function runsOf(result, args) {
  if ((result.stdout ?? "").trim() === "") {
    throw new SilentStatus(`${STATUS} ended with exit code 0 and printed nothing`);
  }
  const { runs } = archonJson(() => result, args);
  if (!Array.isArray(runs)) {
    throw new Error(`${STATUS} failed: its reply had no list of runs`);
  }
  return runs;
}

// `spawn` is the tests' seam.
export function liveRuns(cwd, spawn = spawnSync) {
  const args = ["workflow", "status", "--json"];
  const result = spawn("archon", args, { cwd, encoding: "utf8" });
  const failure = statusFailure(result);
  if (failure) {
    throw failure;
  }
  return runsOf(result, args);
}
