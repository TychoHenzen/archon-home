// Runs the npm command of deps.mjs, and again while the network is down.
//
// The install reads the registry, so a dropped network fails it, as it
// failed whole AI nodes in December 2026 (ENOTFOUND). An install that
// failed with npm's own network error is run again after the pauses below,
// which wait out the same outage of about seven minutes that the AI nodes
// of pbi-task wait out. Any other failure ends the node at once.
import { spawnSync } from "node:child_process";
import process from "node:process";

// ASSUMPTION: npm words a registry it cannot reach with one of these codes,
// or with a line that starts "npm error network" ("npm ERR! network" before
// npm 7), as it did in the failed runs. A failure with none of them, such
// as a lockfile that disagrees with package.json, is not retried.
const NETWORK_CODES = [
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
].join("|");
const NETWORK_FAILURE = new RegExp(`\\b(?:${NETWORK_CODES})\\b|^npm (?:error|ERR!) network\\b`, "mu");
// 30, 60, 120 and 240 seconds, so an install keeps inside its node's timeout.
export const RETRY_PAUSES_MS = [30000, 60000, 120000, 240000];
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

// npm's output goes to stderr, so the node's stdout stays the one line
// this prints. Its own errors are read here, to tell a dropped network from
// a failure that no wait cures, and then passed on to stderr. The arguments
// are constants, so the shell (which Windows needs to start npm.cmd) takes
// nothing from outside.
export function runNpm(repo, args) {
  const result = spawnSync(`npm ${args.join(" ")}`, {
    cwd: repo,
    shell: true,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ["ignore", 2, "pipe"],
    windowsHide: true,
  });
  const output = result.stderr ?? "";
  process.stderr.write(output);
  return {
    status: result.status ?? 1,
    error: result.error?.message ?? "",
    output,
  };
}

// The install is synchronous, so a pause blocks the thread.
export function sleep(milliseconds) {
  const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  Atomics.wait(cell, 0, 0, milliseconds);
}

// Runs npm, and runs it again after each pause while it fails with a network
// error. The last try's result comes back as it is. Only an install comes
// through here, so a second run repeats nothing but the download.
export function runUntilReached({ repo, args, run, pauses, pause }) {
  let result = run(repo, args);
  let tries = 1;
  for (const milliseconds of pauses) {
    if (result.status === 0 || !NETWORK_FAILURE.test(result.output ?? "")) break;
    process.stderr.write(
      `npm ${args[0]} could not reach the network; trying again in ${milliseconds / 1000} seconds\n`,
    );
    pause(milliseconds);
    result = run(repo, args);
    tries += 1;
  }
  return { ...result, tries };
}

