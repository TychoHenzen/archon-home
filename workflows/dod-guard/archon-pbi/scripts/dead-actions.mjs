// What the sweep of dead runs (dead-runs.mjs) does to a run it gives up on or
// gives another chance: Archon's own commands, run as the owner's environment.
import { spawn } from "node:child_process";
import { ownEnvironment } from "./ask.mjs";

const ABANDON_MS = 2 * 60_000;

// The resumed run works for an hour or more, so it gets a process of its own
// that outlives this one. One that never starts leaves the run dead, and a
// later sweep abandons it.
export function startResume({ id, cwd }) {
  const child = spawn("archon", ["workflow", "resume", id, "--detach"], {
    cwd,
    env: ownEnvironment(),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

export function abandon({ id, cwd }, run) {
  const options = { cwd, env: ownEnvironment(), encoding: "utf8", timeout: ABANDON_MS };
  const result = run("archon", ["workflow", "abandon", id], options);
  if (result.status === 0) {
    return "was abandoned";
  }
  return `could not be abandoned: ${String(result.stderr || result.error?.message).trim()}`;
}
