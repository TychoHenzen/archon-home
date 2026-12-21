import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const COMMANDS = [
  ["github-keeps.mjs", "prove"],
  ["others.mjs", "list"],
  ["plain-cli.mjs", "start"],
  ["render-cli.mjs", "start"],
  ["tdd-cli.mjs", "start"],
];

// Each command reads --issue before it reaches GitHub. github-keeps.mjs reads
// the checkout's head first, so --repo names this one.
for (const [script, command] of COMMANDS) {
  test(`${script} ${command} refuses an --issue that is not an issue number`, (t) => {
    const dir = scratch(t);
    for (const value of ["0", "1.5", "x"]) {
      const flags = ["--repository=x/y", `--issue=${value}`, `--dir=${dir}`, `--repo=${HERE}`];
      const args = [`${HERE}${script}`, command, ...flags];
      const refused = spawnSync(process.execPath, args, { encoding: "utf8" });
      assert.equal(refused.status, 2, refused.stderr);
      assert.equal(refused.stderr, `${script}: --issue must be an issue number, not ${value}\n`);
    }
  });
}
