// What the sweep of dead runs (dead-runs.mjs) does to a run it gives up on or
// gives another chance: Archon's own commands, run as the owner's environment.
import { spawn, spawnSync } from "node:child_process";
import { workflowRunAction } from "../../archon-shared/scripts/archon.mjs";
import { ownEnvironment } from "./ask.mjs";

const ABANDON_MS = 2 * 60_000;

// The resumed run works for an hour or more, so it gets a process of its own
// that outlives this one. One that never starts leaves the run dead, and a
// later sweep abandons it.
export function startResume({ id, cwd }) {
  const env = ownEnvironment();
  const run = (command, args) => spawnSync(command, args, { cwd, env, encoding: "utf8" });
  const child = spawn("archon", workflowRunAction(run, "resume", id), {
    cwd,
    env,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

export function abandon({ id, cwd }, run) {
  const options = { cwd, env: ownEnvironment(), encoding: "utf8" };
  const args = workflowRunAction((command, argv) => run(command, argv, options), "abandon", id);
  const result = run("archon", args, { ...options, timeout: ABANDON_MS });
  if (result.status === 0) {
    return "was abandoned";
  }
  return `could not be abandoned: ${String(result.stderr || result.error?.message).trim()}`;
}
