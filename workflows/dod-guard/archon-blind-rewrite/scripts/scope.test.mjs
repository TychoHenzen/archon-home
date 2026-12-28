import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listFiles, readManifest, readText } from "../../archon-shared/mcp/scoped-files.mjs";
import { git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { prepareScope } from "./scope.mjs";

test("the blind writer cannot read the original or identified copies from the checkout", (t) => {
  const repo = realpathSync(initRepo(t, "rewrite-scope-"));
  const dir = scratch(t, "rewrite-scope-");
  mkdirSync(join(repo, "selected"));
  mkdirSync(join(repo, "copies"));
  for (const [file, text] of [
    ["selected/entry.md", "old"], ["copies/quoted.md", "copy"], ["caller.md", "caller"], ["ignored.md", "untracked"],
  ]) {
    writeFileSync(join(repo, file), text);
    if (file !== "ignored.md") git(repo, ["add", "--", file]);
  }
  const options = { dir, repo, target: "selected" };
  prepareScope({ ...options, phase: "contract" });
  const contract = readManifest(dir, "rewrite-files.json");
  assert.deepEqual(Object.keys(contract.write).sort(), ["contract", "verbatim"]);
  assert.equal(readText(contract.read, { scope: "target", path: "entry.md" }), "old");
  prepareScope({ ...options, phase: "writer" }, ["copies"]);
  const writer = readManifest(dir, "rewrite-files.json");
  assert.deepEqual(listFiles(writer.read, { scope: "checkout" }), ["caller.md"]);
  assert.throws(() => readText(writer.read, { scope: "checkout", path: "copies/quoted.md" }), /not tracked/);
  assert.throws(() => readText(writer.read, { scope: "checkout", path: "selected/entry.md" }), /not tracked/);
  assert.equal(writer.read.target, undefined);
  assert.equal(writer.write, undefined);
  assert.deepEqual(writer.replacement, { checkout: repo, target: "selected", directory: true });
});
