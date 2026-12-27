import assert from "node:assert/strict";
import { linkSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../scripts/testing.mjs";
import { listFiles, readText, scopedTools } from "./scoped-files.mjs";

test("file tools stick to explicitly declared paths and do not provide shell or writes", (t) => {
  const root = realpathSync(scratch(t));
  const source = join(root, "source");
  const other = join(root, "other");
  mkdirSync(source);
  mkdirSync(other);
  writeFileSync(join(source, "target.md"), "First line.\r\nThe allowed evidence.\r\nLast line.");
  writeFileSync(join(other, "secret.md"), "Not in the scope.");
  linkSync(join(other, "secret.md"), join(source, "hardlink.md"));
  symlinkSync(other, join(source, "junction"), "junction");

  const scopes = { rewrite: source, contract: join(source, "target.md") };
  assert.equal(readText(scopes, { scope: "contract", startLine: 2, lineCount: 1 }), "The allowed evidence.");
  assert.deepEqual(listFiles(scopes, { scope: "rewrite" }), ["hardlink.md", "target.md"]);
  const tools = scopedTools(scopes);
  assert.deepEqual(tools.map(({ definition }) => definition.name), ["read_text", "list_files", "search_text"]);
  const found = (pattern) => tools[2].run({ scope: "contract", pattern }).text;
  assert.equal(found("^The allowed"), "2:The allowed evidence.");
  assert.equal(found("line\\.$"), "1:First line.\n3:Last line.");
  assert.equal(found("absent"), "");
  assert.throws(() => found("("), /Invalid search pattern: /);
  assert.throws(() => readText(scopes, { scope: "rewrite", path: "../other/secret.md" }), /relative path/);
  assert.throws(() => readText(scopes, { scope: "rewrite", path: "junction/secret.md" }), /Links and aliases/);
  assert.throws(() => readText(scopes, { scope: "rewrite", path: "hardlink.md" }), /reader limits/);
  assert.throws(() => readText(scopes, { scope: "missing" }), /Unknown file scope/);
});
