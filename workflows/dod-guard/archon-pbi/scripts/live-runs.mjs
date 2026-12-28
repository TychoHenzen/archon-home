// Asking Archon for its list of live workflow runs, and what each way the
// status command can end says (SilentStatus and the errors around it).
import { spawnSync } from "node:child_process";
import { listedRuns } from "../../archon-shared/scripts/archon.mjs";
import { timeoutFor } from "./deadline.mjs";

// A status command that printed nothing, whether it failed or exited 0: a
// queue's tick goes busy on it (busyReason below), and the next tick lists the
// runs again. A failure that printed a message, text that is not JSON and
// Archon's own refusal are plain Errors and fail the run.
export class SilentStatus extends Error {}

const STATUS = "archon workflow status";

const endedAs = ({ status, signal }) => (signal ? `was stopped by ${signal}` : `ended with exit code ${status}`);
// What the command printed: its stderr, else its stdout, with blank text as nothing.
const printed = ({ stderr, stdout }) => [stderr, stdout].map((text) => (text ?? "").trim()).find(Boolean) ?? "";

// Whether the command ran to its end and printed a reply to read.
const answered = ({ status, signal, stdout }) => !signal && status === 0 && (stdout ?? "").trim() !== "";

// How the status command failed, as an error, or null when it exited 0 with a
// reply on stdout. The message names its exit code or the signal that stopped
// it, and what it printed.
function statusFailure(result) {
  if (result.error) {
    const failure = new Error(`${STATUS} could not be started: ${result.error.message}`);
    failure.code = result.error.code;
    return failure;
  }
  if (answered(result)) {
    return null;
  }
  const how = `${STATUS} ${endedAs(result)}`;
  const said = printed(result);
  return said === "" ? new SilentStatus(`${how} and printed nothing`) : new Error(`${how}: ${said}`);
}

// The project's running and paused runs. It leaves out a pending run. A reply
// that is not a list of runs is read by listedRuns (archon-shared), which
// Archon's other readers share. `spawn` is the tests' seam.
export function liveRuns(cwd, spawn = spawnSync, deadline = null) {
  const args = ["workflow", "status", "--json"];
  const result = spawn("archon", args, { cwd, encoding: "utf8", timeout: timeoutFor(deadline) || undefined });
  const failure = statusFailure(result);
  if (failure) {
    throw failure;
  }
  timeoutFor(deadline);
  return listedRuns(() => result, args);
}
