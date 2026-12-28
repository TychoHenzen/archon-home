import assert from "node:assert/strict";
import { linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../scripts/testing.mjs";
import { editTools, replaceText, writeReplacement, writeText } from "./scoped-edit.mjs";
import { listFiles, readText } from "./scoped-files.mjs";

test("the tool edits only the named output and refuses aliases", (t) => {
  const dir = realpathSync(scratch(t));
  const output = join(dir, "draft.md");
  const other = join(dir, "other.md");
  writeFileSync(other, "original");
  const write = { draft: output, hardlink: join(dir, "hardlink.md") };
  linkSync(other, write.hardlink);
  const outsideScope = () => writeText(write, { scope: "other.md", text: "changed" });
  assert.throws(outsideScope, /Unknown output/);
  assert.throws(() => writeText(write, { scope: "hardlink", text: "changed" }), /Linked output/);
  const sub = join(dir, "sub");
  mkdirSync(sub);
  const alias = join(dir, "alias");
  symlinkSync(sub, alias, "junction");
  assert.throws(() => writeText({ alias: join(alias, "draft.md") }, { scope: "alias", text: "changed" }), /Linked output directory/);
  writeText(write, { scope: "draft", text: "first" });
  writeText(write, { scope: "draft", text: "second" });
  assert.equal(readFileSync(output, "utf8"), "second");
  assert.equal(readFileSync(other, "utf8"), "original");
  const tool = editTools({ read: {}, write: { draft: output } }).find(({ definition }) => definition.name === "write_text");
  assert.deepEqual(tool.definition.inputSchema.properties.scope.enum, ["draft"]);
});

test("a tracked checkout scope does not list or read untracked files", (t) => {
  const dir = realpathSync(scratch(t));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "active.md"), "shown");
  writeFileSync(join(dir, "src", "secret.md"), "hidden");
  const scopes = { checkout: { root: dir, tracked: ["src/active.md"] } };
  assert.deepEqual(listFiles(scopes, { scope: "checkout" }), ["src/"]);
  assert.deepEqual(listFiles(scopes, { scope: "checkout", path: "src" }), ["active.md"]);
  assert.equal(readText(scopes, { scope: "checkout", path: "src/active.md" }), "shown");
  assert.throws(() => readText(scopes, { scope: "checkout", path: "src/secret.md" }), /not tracked/);
});

test("exact replacement preserves the surrounding bytes and refuses repeated text", (t) => {
  const dir = realpathSync(scratch(t));
  const target = join(dir, "note.md");
  writeFileSync(target, "\uFEFFfirst\r\nOLD\r\nline\r\nlast last\r\n");
  const scopes = { target };
  assert.throws(() => replaceText(scopes, { scope: "target", before: "last", after: "changed" }), /one match/);
  assert.throws(() => replaceText(scopes, { scope: "not-target", before: "OLD", after: "changed" }), /Unknown output/);
  replaceText(scopes, { scope: "target", before: "OLD\nline", after: "new\nrule" });
  assert.equal(readFileSync(target, "utf8"), "\uFEFFfirst\r\nnew\r\nrule\r\nlast last\r\n");
  assert.deepEqual(
    editTools({ read: scopes, replace: scopes }).map(({ definition }) => definition.name),
    ["read_text", "list_files", "search_text", "replace_text"],
  );
});

test("a replacement can create its own nested files but cannot escape through a path or link", (t) => {
  const checkout = realpathSync(scratch(t));
  const replacement = { checkout, target: "src/selected", directory: true };
  assert.throws(() => writeReplacement(replacement, { path: "../outside.md", text: "bad" }), /safe relative/);
  assert.throws(() => writeReplacement(replacement, { path: ".git/config", text: "bad" }), /safe relative/);
  assert.throws(() => writeReplacement(replacement, { path: "nul .txt", text: "bad" }), /safe relative/);
  writeReplacement(replacement, { path: "nested/entry.md", text: "new" });
  assert.equal(readFileSync(join(checkout, "src", "selected", "nested", "entry.md"), "utf8"), "new");
  symlinkSync(checkout, join(checkout, "src", "selected", "linked"), "junction");
  assert.throws(() => writeReplacement(replacement, { path: "linked/outside.md", text: "bad" }), /unlinked/);
  const single = { checkout, target: "new/deep/one.md", directory: false };
  assert.throws(() => writeReplacement(single, { path: "extra.md", text: "bad" }), /single file/);
  writeReplacement(single, { text: "one" });
  assert.equal(readFileSync(join(checkout, "new", "deep", "one.md"), "utf8"), "one");
});
