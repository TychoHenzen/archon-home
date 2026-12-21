// Preloaded after fake-gh-preload.mjs (lock-start.mjs). It answers the two
// dod-guard scripts that reach the GitHub Project, which run as node child
// processes, and passes every other command on.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import process from "node:process";

const real = childProcess.spawnSync;
const project = { ownerLogin: "o", number: 1, basePath: "users/o" };
const ANSWERS = {
  "linked-project.mjs": () => {
    const status = Number(process.env.FAKE_LINKED_PROJECT_EXIT);
    return { status, stdout: JSON.stringify({ project }) };
  },
  "project-status.mjs": () => ({ status: 0, stdout: "" }),
};

childProcess.spawnSync = (command, args, ...rest) => {
  const script = command === process.execPath ? basename(String(args?.[0])) : "";
  return Object.hasOwn(ANSWERS, script) ? { stderr: "", ...ANSWERS[script]() } : real(command, args, ...rest);
};
syncBuiltinESMExports();
