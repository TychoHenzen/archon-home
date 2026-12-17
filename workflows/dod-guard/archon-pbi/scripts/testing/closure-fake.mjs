// dod-guard's closure.mjs as the closure-run tests need it, run through the
// real execFileSync.
import { execFileSync } from "node:child_process";

// Given --say=<line>, it fails the way closure.mjs fails: that one line on
// stderr, and exit 1. Otherwise it prints an empty plan.
const FAKE = [
  'const said = process.argv.find((arg) => arg.startsWith("--say="));',
  "if (said) {",
  "  process.stderr.write(`${said.slice(6)}\\n`);",
  "  process.exitCode = 1;",
  "} else {",
  "  process.stdout.write('{\"closes\":[]}\\n');",
  "}",
].join(" ");

export const say = (line) => `--say=${line}`;

// Runs the fake in place of closure.mjs with the options closure() passes. A
// closure() that stopped piping stderr would leave the thrown error without
// closure's line.
export const fake = (file, [, ...args], options) =>
  execFileSync(file, ["-e", FAKE, "--", ...args], options);
