// The command line of result-follow-up-move.mjs, which a session starts
// from refine-spec.md and submit.md (#163):
//
//   node result-follow-up-file.mjs file --repository=o/r --issue=89 --spec=<file>
//   node result-follow-up-file.mjs move --repository=o/r --issue=89 --spec=<file> [--pull=108]
//
// `file` is for refinement, which writes the spec itself: it files the
// follow-up and names it on the issue. `move` is for a line that is already on
// the issue's checklist: it also takes the line off that checklist and off the
// pull request's. The spec file is JSON, { "what", "command", "words" }, where
// `words` is the owner's bound word for word.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { runProcess } from "./discoveries.mjs";
import { fileFollowUp } from "./result-follow-up-move.mjs";

function numberOf(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--${name} must be an issue or pull request number, not ${value}`);
  }
  return number;
}

function specOf(file) {
  try {
    const { what, command, words } = JSON.parse(readFileSync(file, "utf8"));
    return { what, command, words };
  } catch (error) {
    throw new Error(`--spec ${file} is not a JSON file with what, command and words: ${error.message}`);
  }
}

const COMMANDS = ["file", "move"];

// The request that the command `name` (file or move) makes of fileFollowUp,
// from its parsed options: only `move` takes the line off the checklists, and
// only a `--pull` names a pull request whose checklist it leaves.
export function requestOf(name, args) {
  return {
    repository: args.repository,
    issue: numberOf(args.issue, "issue"),
    pull: args.pull === undefined ? null : numberOf(args.pull, "pull"),
    ...specOf(args.spec),
    take: name === "move",
  };
}

function run(name, args) {
  const request = requestOf(name, args);
  const scratch = mkdtempSync(join(tmpdir(), "pbi-result-follow-up-"));
  try {
    return JSON.stringify(fileFollowUp(runProcess, { ...request, scratch }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

runCli({
  url: import.meta.url,
  name: "result-follow-up-file.mjs",
  required: ["repository", "issue", "spec"],
  commands: Object.fromEntries(COMMANDS.map((name) => [name, (args) => run(name, args)])),
});
