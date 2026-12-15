// The command-line shell every archon-* workflow script shares: parse
// `<command> --name=value...`, run the named command, print its output, and
// exit 2 with the script's name on any error.
//
// A command returns the text to print, or { out, code } when its exit code
// carries the verdict (an empty out prints nothing). It may add `err`, a
// sentence for stderr that says why the code is not 0: Archon shows a failed
// node's stderr as its error, and a JSON report there explains nothing.
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const OPTION = /^--([\w-]+)=(.*)$/s;

// Whether the module at `url` (its import.meta.url) is the script node was
// started with. Archon 0.18 starts a run's scripts through a link into its
// workflow-source store, and Node's loader resolves that link for the module's
// URL but leaves process.argv[1] as typed, so the script path is resolved the
// same way before the two are compared.
export function isEntry(url) {
  return entryCheck(url).entry;
}

// The entry check and, when it fails, why: { entry, reason }.
function entryCheck(url) {
  const script = process.argv[1];
  if (!script) {
    return { entry: false, reason: "node was started without a script path" };
  }
  try {
    const resolved = pathToFileURL(realpathSync(script)).href;
    return { entry: resolved === url, reason: `${script} resolves to ${resolved}, not to ${url}` };
  } catch (error) {
    return { entry: false, reason: `${script} could not be resolved: ${error.message}` };
  }
}

// Whether node was started with a script whose file name is this module's own.
// It separates a script that really is the program, but failed the entry check
// because its path could not be resolved or resolved somewhere else, from a
// module that a test or another script imports.
// ASSUMPTION: no script imports a module that carries its own file name (a
// test is <name>.test.mjs, never <name>.mjs), so the names match only when
// the module is the program.
function startedAsProgram(url) {
  const script = process.argv[1];
  return Boolean(script) && basename(script) === basename(fileURLToPath(url));
}

export function parseArgs(argv, required = []) {
  const [command, ...rest] = argv;
  const parsed = { command };
  for (const arg of rest) {
    const match = OPTION.exec(arg);
    if (!match) {
      throw new Error(`unknown argument: ${arg}`);
    }
    parsed[match[1]] = match[2];
  }
  for (const name of required) {
    if (!parsed[name]) {
      throw new Error(`missing --${name}`);
    }
  }
  return parsed;
}

// A count option such as --limit, which must be a whole number above 0.
export function countOption(value, name) {
  const count = Number(value);
  if (value === undefined || value === "" || !Number.isInteger(count) || count < 1) {
    throw new Error(`--${name} must be a whole number above 0, not ${value}`);
  }
  return count;
}

// A true-or-false option such as a workflow's pick_only, named as the
// workflow input it comes from. Any other value refuses the run.
export function flagOption(value, name) {
  if (value !== "true" && value !== "false") {
    throw new Error(`${name} must be "true" or "false"; received ${JSON.stringify(value)}`);
  }
  return value === "true";
}

function invoke(commands, args) {
  const command = Object.hasOwn(commands, args.command) ? commands[args.command] : undefined;
  if (!command) {
    throw new Error(`unknown command: ${args.command}`);
  }
  const result = command(args);
  return typeof result === "string" ? { out: result, code: 0 } : result;
}

// Runs the CLI when `url` (the caller's import.meta.url) is the entry script,
// and does nothing when the module is only imported. A script that was started
// as the program but fails the entry check exits 2 and says why: it used to
// print nothing and exit 0, and Archon then failed the node on the empty
// output with no hint of the cause.
export function runCli({ url, name, commands, required = [] }) {
  const { entry, reason } = entryCheck(url);
  if (!entry) {
    if (startedAsProgram(url)) {
      process.stderr.write(`${name}: started as the program but not recognised as the entry script: ${reason}\n`);
      process.exitCode = 2;
    }
    return;
  }
  try {
    const { out, code, err } = invoke(commands, parseArgs(process.argv.slice(2), required));
    if (out !== "") {
      process.stdout.write(`${out}\n`);
    }
    if (err) {
      process.stderr.write(`${name}: ${err}\n`);
    }
    process.exitCode = code;
  } catch (error) {
    process.stderr.write(`${name}: ${error.message}\n`);
    process.exitCode = 2;
  }
}
