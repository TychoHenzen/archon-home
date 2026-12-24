// Preloaded into a pbi.mjs run (work-guard-entry.test.mjs). It answers the
// `archon workflow` listings from the environment and passes every other
// command on, so no real Archon is asked:
//   status                    FAKE_ARCHON_STATUS, exit FAKE_ARCHON_STATUS_EXIT (0)
//   runs --status pending     FAKE_ARCHON_PENDING
//   runs (the latest runs)    FAKE_ARCHON_LATEST
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";

const real = childProcess.spawnSync;

function answer(args) {
  if (args[1] === "status") {
    const { FAKE_ARCHON_STATUS: stdout, FAKE_ARCHON_STATUS_ERR: stderr, FAKE_ARCHON_STATUS_EXIT: exit } = process.env;
    return { status: Number(exit ?? 0), stdout: stdout ?? "", stderr: stderr ?? "" };
  }
  const pending = args.includes("--status") && args[args.indexOf("--status") + 1] === "pending";
  return { status: 0, stdout: process.env[pending ? "FAKE_ARCHON_PENDING" : "FAKE_ARCHON_LATEST"] ?? "", stderr: "" };
}

childProcess.spawnSync = (command, args, ...rest) =>
  command === "archon" && args?.[0] === "workflow" ? answer(args) : real(command, args, ...rest);
syncBuiltinESMExports();
