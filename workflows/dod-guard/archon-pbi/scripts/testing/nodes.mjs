// Runs a workflow's bash node the way Archon does: its `$node.output`
// references are replaced by the text of that output, and bash reads the
// script on stdin, so the run meets no command-line limit of its own. A test
// that feeds a node an output over 40,000 characters then shows whether the
// node's own text keeps that output off node's command line, which Windows
// limits to 32,767 characters.
//
// ASSUMPTION: Archon's substitution is one of two forms. A short output
// stands in place as a shell-quoted string (`quoted`). A large one spills to
// a file, and archon validate warns that a bare reference then "can
// word-split and expand globs", which is what an unquoted `$(cat file)` does
// (`spilled`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// The workflow pack: the folder that holds every archon-* folder.
export const PACK = fileURLToPath(new URL("../../../", import.meta.url));

export const slash = (path) => path.replaceAll("\\", "/");

const read = (file) =>
  readFileSync(join(PACK, file), "utf8").replaceAll("\r\n", "\n");

// The lines of the top-level node `id` in a workflow's text, up to the next.
export function yamlNode(file, id) {
  const lines = read(file).split("\n");
  const start = lines.indexOf(`  - id: ${id}`);
  assert.notEqual(start, -1, `${file} has no node ${id}`);
  const end = lines.findIndex(
    (line, at) => at > start && /^ {2}- id: /u.test(line),
  );
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

// The script of the node's `bash: |` block, or of its `script: |` block (a bun
// node's) when `key` is "script", without its indentation.
export function bashOf(file, id, key = "bash") {
  const lines = yamlNode(file, id).split("\n");
  const at = lines.findIndex((line) => RegExp(`^\\s+${key}: \\|\\s*$`, "u").test(line));
  assert.notEqual(at, -1, `${id} has no ${key} block`);
  const indent = /^ */u.exec(lines[at + 1])[0].length;
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(indent))) {
      break;
    }
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

// An output as Archon puts a short one into the script.
export const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

// An output as Archon puts a large one into the script: unquoted, read from
// a file.
export function spilled(text, file) {
  writeFileSync(file, text);
  return `$(cat '${slash(file)}')`;
}

// Git's bash where the machine has it, because a bare `bash` on a Windows
// machine can be the one that starts the Linux subsystem.
function bashPath() {
  const files = process.env.ProgramFiles ?? "C:/Program Files";
  const git = join(files, "Git", "bin", "bash.exe");
  return process.platform === "win32" && existsSync(git) ? git : "bash";
}

const REFERENCE = /\$(?:[A-Za-z][\w-]*\.output(?:\.\w+)*|INPUTS\.\w+)/gu;

// Runs node `id` of `file` with `substitutions`, which maps every reference
// in its script to the shell text that stands for it. `dir` is the run's
// artifacts folder, and `env` adds to the script's environment. The result
// is spawnSync's.
export function runNode({ file, id, ...rest }) {
  return runScript({ script: bashOf(file, id), ...rest });
}

// The same for a script's text.
export function runScript({ script, substitutions, dir, cwd = dir, env = {} }) {
  for (const reference of new Set(script.match(REFERENCE))) {
    assert.ok(
      Object.hasOwn(substitutions, reference),
      `${reference} in a script the test did not substitute`,
    );
  }
  const filled = script.replace(REFERENCE, (ref) => substitutions[ref]);
  const paths = { PACK_DIR: slash(PACK), ARTIFACTS_DIR: slash(dir) };
  const run = { ...process.env, ...paths, ...env };
  const options = { input: filled, cwd, env: run, encoding: "utf8" };
  return spawnSync(bashPath(), ["-s"], { ...options, maxBuffer: 1 << 26 });
}
