import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { parseArgs } from "./cli.mjs";
import { scratch } from "./testing.mjs";

// A script that prints `hi <dir>` through runCli, written into `folder`.
function writeTool(folder) {
  const script = join(folder, "tool.mjs");
  const cli = pathToFileURL(join(import.meta.dirname, "cli.mjs")).href;
  writeFileSync(
    script,
    `import { runCli } from ${JSON.stringify(cli)};\n` +
      "runCli({ url: import.meta.url, name: 'tool', commands: { say: (args) => `hi ${args.dir}` } });\n",
  );
  return script;
}

test("options parse into one object and a missing required one is named", () => {
  assert.deepEqual(parseArgs(["check", "--dir=a", "--text=x=y\nz"], ["dir"]), {
    command: "check",
    dir: "a",
    text: "x=y\nz",
  });
  assert.throws(() => parseArgs(["check"], ["dir"]), /missing --dir/);
  assert.throws(() => parseArgs(["check", "dir"]), /unknown argument: dir/);
});

test("the entry script prints its output, sets its exit code, and exits 2 on an error", (t) => {
  const dir = scratch(t);
  const script = join(dir, "tool.mjs");
  const cli = pathToFileURL(join(import.meta.dirname, "cli.mjs")).href;
  writeFileSync(
    script,
    `import { runCli } from ${JSON.stringify(cli)};\n` +
      "runCli({ url: import.meta.url, name: 'tool', required: ['dir'], commands: {\n" +
      "  say: (args) => `hi ${args.dir}`,\n" +
      "  verdict: () => ({ out: '', code: 1 }),\n" +
      "} });\n",
  );
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  assert.equal(run("say", "--dir=x").stdout, "hi x\n");
  const verdict = run("verdict", "--dir=x");
  assert.equal(verdict.status, 1);
  assert.equal(verdict.stdout, "");
  const unknown = run("toString", "--dir=x");
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /^tool: unknown command: toString/);
});

// Archon 0.18 starts a run's scripts through a link (a junction on Windows)
// from the run's workflow-source folder into a shared store. Node resolves
// that link for the module's own URL but leaves process.argv[1] as typed, so
// a plain comparison of the two took every such script for an import and it
// printed nothing.
test("the entry script still runs when it is started through a linked folder", (t) => {
  const dir = scratch(t);
  const real = join(dir, "store");
  mkdirSync(real);
  writeTool(real);
  const link = join(dir, "run");
  symlinkSync(real, link, "junction");
  const run = spawnSync(process.execPath, [join(link, "tool.mjs"), "say", "--dir=x"], { encoding: "utf8" });
  assert.equal(run.stderr, "");
  assert.equal(run.stdout, "hi x\n");
  assert.equal(run.status, 0);
});

// Each script below deletes the file node was started with before runCli
// looks at it, which is how a run's copy of the pack looks when it cannot be
// resolved: realpathSync throws and the entry check answers false.
const VANISH = "import { unlinkSync } from 'node:fs';\nunlinkSync(process.argv[1]);\n";

test("a script started as the program whose path cannot be resolved exits 2 and says why", (t) => {
  const dir = scratch(t);
  const script = join(dir, "tool.mjs");
  const cli = pathToFileURL(join(import.meta.dirname, "cli.mjs")).href;
  writeFileSync(
    script,
    VANISH +
      `const { runCli } = await import(${JSON.stringify(cli)});\n` +
      "runCli({ url: import.meta.url, name: 'tool', commands: { say: (args) => `hi ${args.dir}` } });\n",
  );
  const run = spawnSync(process.execPath, [script, "say", "--dir=x"], { encoding: "utf8" });
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /^tool: started as the program but not recognised as the entry script: .*tool\.mjs could not be resolved: .+\n$/);
  assert.equal(run.status, 2);
});

test("a module imported by a program whose path cannot be resolved does nothing", (t) => {
  const dir = scratch(t);
  const tool = writeTool(dir);
  const importer = join(dir, "importer.mjs");
  writeFileSync(importer, `${VANISH}await import(${JSON.stringify(pathToFileURL(tool).href)});\n`);
  const run = spawnSync(process.execPath, [importer, "say", "--dir=x"], { encoding: "utf8" });
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
  assert.equal(run.status, 0);
});

test("a module that only imports a runCli script prints nothing", (t) => {
  const dir = scratch(t);
  const tool = writeTool(dir);
  const importer = join(dir, "importer.mjs");
  writeFileSync(importer, `import ${JSON.stringify(pathToFileURL(tool).href)};\n`);
  const run = spawnSync(process.execPath, [importer, "say", "--dir=x"], { encoding: "utf8" });
  assert.equal(run.stdout, "");
  assert.equal(run.status, 0);
});

test("a command's err goes to stderr under the script's name, beside its report", (t) => {
  const dir = scratch(t);
  const script = join(dir, "tool.mjs");
  const cli = pathToFileURL(join(import.meta.dirname, "cli.mjs")).href;
  writeFileSync(
    script,
    `import { runCli } from ${JSON.stringify(cli)};\n` +
      "runCli({ url: import.meta.url, name: 'tool', commands: { run: () => ({ out: '{}', code: 1, err: 'it broke' }) } });\n",
  );
  const run = spawnSync(process.execPath, [script, "run"], { encoding: "utf8" });
  assert.equal(run.stdout, "{}\n");
  assert.equal(run.stderr, "tool: it broke\n");
  assert.equal(run.status, 1);
});
