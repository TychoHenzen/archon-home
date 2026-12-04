import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { materialize } from "./original.mjs";

const SCRIPT = fileURLToPath(new URL("./original.mjs", import.meta.url));
const UNTRACKED = /no tracked file at missing/;
const MISSING_COMMIT = /missing --commit/;
let repo;
let commit;

function git(...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "original-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "core.autocrlf", "false");
  mkdirSync(join(repo, "component", "inner"), { recursive: true });
  writeFileSync(join(repo, "component", "module.js"), "export const a = 1;\r\n");
  writeFileSync(join(repo, "component", "inner", "util.js"), "export const $Format:%H$ = 2;\n");
  writeFileSync(
    join(repo, ".gitattributes"),
    "component/module.js export-ignore\ncomponent/inner/util.js export-subst\n",
  );
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  commit = git("rev-parse", "HEAD");
});

after(() => rmSync(repo, { recursive: true, force: true }));

test("export attributes do not drop or rewrite files", () => {
  const dir = mkdtempSync(join(tmpdir(), "original-out-"));
  try {
    assert.equal(materialize({ commit, target: "component", dir, cwd: repo }), 2);
    assert.equal(readFileSync(join(dir, "component", "module.js"), "utf8"), "export const a = 1;\r\n");
    assert.equal(readFileSync(join(dir, "component", "inner", "util.js"), "utf8"), "export const $Format:%H$ = 2;\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a single file target is written at its repository path", () => {
  const dir = mkdtempSync(join(tmpdir(), "original-out-"));
  try {
    assert.equal(materialize({ commit, target: "component/module.js", dir, cwd: repo }), 1);
    assert.equal(readFileSync(join(dir, "component", "module.js"), "utf8"), "export const a = 1;\r\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an untracked target exits 2 from the command line", () => {
  const dir = mkdtempSync(join(tmpdir(), "original-out-"));
  try {
    const result = spawnSync(process.execPath, [SCRIPT, `--commit=${commit}`, "--target=missing", `--dir=${dir}`], {
      cwd: repo,
      encoding: "utf8",
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, UNTRACKED);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Archon 0.18 starts a run's scripts through a link from the run's
// workflow-source folder into a shared store, so the command line must work
// when the script is reached that way. The pack's two files are copied into a
// scratch store so the link never points at the real pack.
test("the command line works when the script is reached through a linked folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "original-link-"));
  try {
    const store = join(dir, "store");
    for (const file of ["archon-blind-rewrite/scripts/original.mjs", "archon-shared/scripts/cli.mjs"]) {
      mkdirSync(join(store, file, ".."), { recursive: true });
      copyFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), join(store, file));
    }
    symlinkSync(store, join(dir, "run"), "junction");
    const out = join(dir, "out");
    const script = join(dir, "run", "archon-blind-rewrite", "scripts", "original.mjs");
    const result = spawnSync(process.execPath, [script, `--commit=${commit}`, "--target=component", `--dir=${out}`], {
      cwd: repo,
      encoding: "utf8",
    });
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "2\n");
    assert.equal(readFileSync(join(out, "component", "module.js"), "utf8"), "export const a = 1;\r\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing option exits 2 from the command line", () => {
  const result = spawnSync(process.execPath, [SCRIPT, "--target=component"], { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, MISSING_COMMIT);
});
