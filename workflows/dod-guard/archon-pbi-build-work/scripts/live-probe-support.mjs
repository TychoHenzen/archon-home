import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

export function digest(directory) {
  const hash = createHash("sha256");
  function add(folder, relative = "") {
    const entries = readdirSync(folder, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = join(folder, entry.name);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) add(path, name);
      else if (entry.isFile()) {
        hash.update(name);
        hash.update(readFileSync(path));
      }
    }
  }
  add(directory);
  return hash.digest("hex");
}

// A Bash node's owning run and paths refer to the parent install. The child
// must enter as a new CLI user in its own home, not as that run's node.
export function isolatedProbeEnv(env, home) {
  const clean = Object.fromEntries(Object.entries(env).filter(
    ([name]) => !/^(?:ARCHON_|WORKFLOW_|INPUTS_|ARTIFACTS_DIR$|PACK_DIR$|DEFAULT_AI_ASSISTANT$)/iu.test(name),
  ));
  return { ...clean, ARCHON_HOME: home };
}

export function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, ...options });
  if (result.error) throw result.error;
  return result;
}
