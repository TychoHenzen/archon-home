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

export function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, ...options });
  if (result.error) throw result.error;
  return result;
}
