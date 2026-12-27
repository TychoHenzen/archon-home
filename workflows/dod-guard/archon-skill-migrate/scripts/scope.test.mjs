import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readManifest } from "../../archon-shared/mcp/scoped-files.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { prepareScope } from "./scope.mjs";

test("the migrator grants one staged scope at a time", (t) => {
  const dir = realpathSync(scratch(t));
  const base = { dir, repo: dir, pack: dir, target: "src/skill.md" };
  const scope = (phase, leaks) => {
    prepareScope({ ...base, phase, leaks });
    return readManifest(dir, "migrate-files.json");
  };
  const reword = scope("reword", "contract.md");
  assert.deepEqual(reword.write, { "contract.md": join(dir, "contract.md") });
  assert.equal(reword.read.target, join(dir, "src", "skill.md"));
  assert.throws(() => scope("reword", "../outside.md"), /Unexpected writer input/);
  const writer = scope("writer");
  assert.equal(Object.keys(writer.read).some((name) => /original|target|checkout/.test(name)), false);
  assert.deepEqual(writer.write, { "body.md": join(dir, "body.md") });
  const audit = scope("audit");
  assert.equal(audit.read.original, join(dir, "original", "src", "skill.md"));
  assert.deepEqual(audit.write, { "audit.md": join(dir, "audit.md") });
  const repair = scope("repair");
  assert.equal(repair.read.original, undefined);
  assert.equal(repair.read["body.md"], repair.write["body.md"]);
  assert.throws(() => prepareScope({ ...base, phase: "audit", target: "../outside.md" }), /repository-relative/);
});
