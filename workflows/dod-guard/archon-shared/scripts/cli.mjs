// The command-line shell every archon-* workflow script shares: parse
// `<command> --name=value...`, run the named command, print its output, and
// exit 2 with the script's name on any error.
//
// A command returns the text to print, or { out, code } when its exit code
// carries the verdict (an empty out prints nothing).
import { realpathSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

const OPTION = /^--([\w-]+)=(.*)$/s;

// Whether the module at `url` (its import.meta.url) is the script node was
// started with. Archon 0.18 starts a run's scripts through a link into its
// workflow-source store, and Node's loader resolves that link for the module's
// URL but leaves process.argv[1] as typed, so the script path is resolved the
// same way before the two are compared.
export function isEntry(url) {
  const script = process.argv[1];
  if (!script) {
    return false;
  }
  try {
    return pathToFileURL(realpathSync(script)).href === url;
  } catch {
    return false;
  }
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
// and does nothing when the module is only imported.
export function runCli({ url, name, commands, required = [] }) {
  if (!isEntry(url)) {
    return;
  }
  try {
    const { out, code } = invoke(commands, parseArgs(process.argv.slice(2), required));
    if (out !== "") {
      process.stdout.write(`${out}\n`);
    }
    process.exitCode = code;
  } catch (error) {
    process.stderr.write(`${name}: ${error.message}\n`);
    process.exitCode = 2;
  }
}
