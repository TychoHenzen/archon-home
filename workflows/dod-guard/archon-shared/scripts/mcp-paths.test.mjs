// Every `mcp:` declaration of the pack names its config file relative to the
// YAML that declares it. Archon looks for such a path beside the workflow
// file, and beside the run's captured copy of it, so a run reads the config of
// the pack it froze and the validator finds it on any machine. The Codex
// migration wrote this machine's home folder into all of them, so CI's
// validator refused 32 nodes and a frozen run read the live pack's config.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PACK = fileURLToPath(new URL("../..", import.meta.url));

// A declaration's path: after an anchor, and inside `{ path: ... }` when the
// servers are optional. An alias (`*name`) repeats an anchored declaration.
const DECLARED = /^\s*mcp:\s*(?:&\S+\s+)?(?:\{\s*path:\s*)?([^\s,}*][^\s,}]*)/u;

function declarations() {
  const found = [];
  for (const folder of readdirSync(PACK, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    for (const name of readdirSync(join(PACK, folder.name)).filter((file) => file.endsWith(".yaml"))) {
      const file = join(PACK, folder.name, name);
      for (const line of readFileSync(file, "utf8").split(/\r?\n/u)) {
        const declared = DECLARED.exec(line);
        if (declared) found.push({ file, path: declared[1] });
      }
    }
  }
  return found;
}

test("every mcp declaration names a pack file from its own workflow's folder", () => {
  const found = declarations();
  assert.ok(found.length >= 30, `only ${found.length} declarations were read`);
  for (const { file, path } of found) {
    // A bare file name would be found in a checkout first, so a repository
    // could hand a queue's session its own servers. `../` leaves the checkout.
    assert.ok(path.startsWith("../"), `${file}: ${path} must start with ../`);
    assert.ok(existsSync(resolve(dirname(file), path)), `${file}: ${path} is not in the pack`);
  }
});
