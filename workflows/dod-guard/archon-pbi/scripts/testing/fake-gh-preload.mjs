// Preloaded into a node process by fake-gh.mjs (NODE_OPTIONS --import). It
// intercepts child_process.spawnSync and execFileSync calls to `gh` and passes
// every other command on, so a script run as a child process posts to this
// file's log instead of GitHub.
//
// A fake `gh` on PATH cannot stand in on Windows, where a child process
// invocation of gh finds only a gh.exe. The synchronous APIs share the same
// fake responses and log.
import childProcess from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";

const real = childProcess.spawnSync;
const realExec = childProcess.execFileSync;
// The flags whose value is a file gh reads, kept whole at the call because a
// script may rewrite the file later.
const FILE_FLAGS = new Set(["--input", "--body-file"]);

function fake(args) {
  const files = {};
  args.forEach((arg, at) => {
    if (FILE_FLAGS.has(arg)) {
      files[arg] = readFileSync(args[at + 1], "utf8");
    }
  });
  const call = JSON.stringify({ args, files });
  appendFileSync(process.env.FAKE_GH_LOG, `${call}\n`);
  const said = args.join(" ");
  const listed = readFileSync(process.env.FAKE_GH_REPLIES, "utf8");
  const reply = JSON.parse(listed).find(([text]) => said.includes(text));
  if (!reply) return { status: 0, stdout: "", stderr: "" };
  // A sequence is useful when the provider readback changes after a mutation.
  const responses = reply[1];
  if (!Array.isArray(responses)) return { status: 0, stdout: responses, stderr: "" };
  const count = readFileSync(process.env.FAKE_GH_LOG, "utf8").trim().split("\n")
    .map((line) => JSON.parse(line).args.join(" ")).filter((call) => call.includes(reply[0])).length;
  return { status: 0, stdout: responses[Math.min(count - 1, responses.length - 1)], stderr: "" };
}

childProcess.spawnSync = (command, args, ...rest) =>
  command === "gh" ? fake(args) : real(command, args, ...rest);
childProcess.execFileSync = (command, args, options) => {
  if (command !== "gh") return realExec(command, args, options);
  const { stdout } = fake(args);
  return options?.encoding ? stdout : Buffer.from(stdout);
};
syncBuiltinESMExports();
