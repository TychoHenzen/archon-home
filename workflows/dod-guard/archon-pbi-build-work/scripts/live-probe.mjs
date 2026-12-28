import process from "node:process";
import { runProbe } from "./live-probe-run.mjs";

const USAGE = [
  "usage: live-probe.mjs target --mode=<success|reject> --revision=<sha>",
  "   or: live-probe.mjs run --pack=<folder> --scratch=<folder> [--cli=<command>]",
].join("\n");
const ACTION_OPTIONS = {
  target: new Set(["mode", "revision"]),
  run: new Set(["pack", "scratch", "cli"]),
};

function argumentsOf(argv) {
  const [action, ...args] = argv;
  const allowed = ACTION_OPTIONS[action];
  if (!allowed) throw new Error(USAGE);

  const options = {};
  for (const argument of args) {
    const match = /^--([\w-]+)=(.+)$/su.exec(argument);
    if (!match) throw new Error(`invalid argument: ${argument}\n${USAGE}`);
    const [, name, value] = match;
    if (!allowed.has(name)) throw new Error(`unknown option for ${action}: --${name}\n${USAGE}`);
    if (Object.hasOwn(options, name)) throw new Error(`duplicate option: --${name}`);
    options[name] = value;
  }

  const required = action === "target" ? ["mode", "revision"] : ["pack", "scratch"];
  const missing = required.filter((name) => !options[name]);
  if (missing.length) throw new Error(`missing required option: ${missing.map((name) => `--${name}`).join(", ")}`);
  return { action, options };
}

function target({ mode, revision }) {
  if (!/^[0-9a-f]{40}$/iu.test(revision)) {
    throw new Error("revision must be a full Git commit SHA");
  }
  if (mode === "reject") {
    process.stderr.write(`probe input rejected (branch ${revision})\n`);
    process.exitCode = 1;
    return;
  }
  if (mode !== "success") throw new Error(`mode must be success or reject; got ${mode}`);
  process.stdout.write(`${JSON.stringify({ revision, result: "branch probe passed" })}\n`);
}

try {
  const { action, options } = argumentsOf(process.argv.slice(2));
  if (action === "target") target(options);
  else runProbe(options);
} catch (error) {
  process.stderr.write(`live-probe.mjs: ${error.message}\n`);
  process.exitCode = 1;
}
