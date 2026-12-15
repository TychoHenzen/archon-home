// Runs one command under a time limit and, when the limit passes, ends the
// command and every process it started, so a test host or Godot that a gate
// began does not outlive the gate (tdd-gates.mjs starts this script for each
// command of a check). spawnSync's own timeout ends only the process it
// started.
//
// Usage: node run-limited.mjs <limit-ms> <program> [args...], in the folder
// the command runs in. It prints one JSON line:
// { status, timedOut, stdout, stderr, error }.
import { spawn, spawnSync } from "node:child_process";
import process from "node:process";

const [limit, program, ...args] = process.argv.slice(2);
// The most output kept of each stream, the end of it, as the check's own
// reader keeps only the end.
const KEPT = 1 << 26;
// How long the output pipes get to close after the command has exited, since
// a process that left the tree can keep one open.
const PIPES_MS = 2000;

const output = { stdout: "", stderr: "" };
let status = null;
let error = "";
let timedOut = false;
let printed = false;

function finish() {
  if (printed) {
    return;
  }
  printed = true;
  const report = JSON.stringify({ status, timedOut, error, ...output });
  process.stdout.write(`${report}\n`, () => process.exit(0));
}

// The command's whole tree: taskkill walks it on Windows, and on other
// systems the command leads a group of its own (`detached` below).
function endTree(pid) {
  if (process.platform === "win32") {
    const tree = ["/pid", String(pid), "/T", "/F"];
    spawnSync("taskkill", tree, { windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

const child = spawn(program, args, {
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
  detached: process.platform !== "win32",
});
for (const name of Object.keys(output)) {
  child[name].setEncoding("utf8");
  child[name].on("data", (chunk) => {
    output[name] += chunk;
    if (output[name].length > KEPT) {
      output[name] = output[name].slice(-KEPT);
    }
  });
}
child.on("error", (failure) => {
  error = failure.message;
  finish();
});
child.on("exit", (code) => {
  status = code;
  setTimeout(finish, PIPES_MS);
});
child.on("close", finish);
setTimeout(() => {
  timedOut = true;
  endTree(child.pid);
  setTimeout(finish, PIPES_MS);
}, Number(limit));
