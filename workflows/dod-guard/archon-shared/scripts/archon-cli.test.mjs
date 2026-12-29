// The commands archon.mjs builds, checked against the help of the Archon that
// is installed. A release that renames a flag or stops taking a bare word then
// fails here and not in a run: Archon 0.20 refused the bare receipt and
// binding of `trigger recover-preparation`, and no test said so, because every
// other test of that call stands in for Archon.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { recoverPreparationAction, workflowRunAction } from "./archon.mjs";

const run = (file, args) => spawnSync(file, args, { encoding: "utf8", timeout: 60_000 });
// CI runs this file twice: with the other script tests, before it installs
// Archon, and again after, with ARCHON_CLI_REQUIRED=1 so that a missing
// Archon fails there and is not skipped.
const installed = run("archon", ["version"]).status === 0;
const skip = !installed && process.env.ARCHON_CLI_REQUIRED !== "1" && "no archon on PATH";

const isFlag = (word) => word.startsWith("--");
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// What is wrong with `args` by the help Archon prints for its first `words`
// words: a flag the help does not name, or more bare words than its usage line
// has places for. An empty list means the help allows the call.
// ASSUMPTION: a flag takes a value when the help writes "<" after it, and a
// usage line starts with two spaces and the command, as 0.20.2 prints them.
function shapeProblems(args, help, words = 2) {
  const command = args.slice(0, words).join(" ");
  const named = (flag) => new RegExp(`(^|[\\s\\[|])${escaped(flag)}(?=[\\s\\]=|]|$)`, "mu").test(help);
  const valued = (flag) => new RegExp(`${escaped(flag)}[ =]<`, "u").test(help);
  const lines = help.split(/\r?\n/u);
  const usage = lines.find((line) => line.startsWith(`  ${command} `) || line === `  ${command}`) ?? "";
  const shown = usage.trim().split(/\s+/u).slice(words);
  const afterFlag = (list, at) => isFlag((list[at - 1] ?? "").replace(/^\[/u, ""));
  const places = shown.filter((word, at) => /^\[?</u.test(word) && !afterFlag(shown, at)).length;
  const rest = args.slice(words);
  const bare = rest.filter((word, at) => !isFlag(word) && !(afterFlag(rest, at) && valued(rest[at - 1]))).length;
  return [
    ...rest.filter((word) => isFlag(word) && !named(word)).map((flag) => `${command} has no ${flag}`),
    ...(bare > places ? [`${command} takes ${places} bare word(s) and was given ${bare}`] : []),
  ];
}

const NEW =
  "  trigger recover-preparation --receipt <receipt-id> --binding <binding-id> --owner <owner-id> --yes [--json]\n";
const OLD = "  trigger recover-preparation <receipt-id> <binding-id> --owner <owner-id> --yes\n";
const bareWords = ["trigger", "recover-preparation", "r-1", "b-1", "--owner", "o-1", "--yes"];
const flags = ["trigger", "recover-preparation", "--receipt", "r-1", "--binding", "b-1", "--owner", "o-1", "--yes"];

test("a call is checked against the flags and the bare words the help allows", () => {
  assert.deepEqual(shapeProblems(flags, NEW), []);
  assert.deepEqual(shapeProblems(bareWords, OLD), []);
  assert.deepEqual(shapeProblems(bareWords, NEW), ["trigger recover-preparation takes 0 bare word(s) and was given 2"]);
  assert.deepEqual(shapeProblems(flags, OLD), [
    "trigger recover-preparation has no --receipt",
    "trigger recover-preparation has no --binding",
  ]);
});

const start = { receipt: "r-1", binding: "b-1", owner: "o-1", host: "local" };
const BUILT = [
  ["resume", () => workflowRunAction(run, "resume", "run-id")],
  ["abandon", () => workflowRunAction(run, "abandon", "run-id", "--json")],
  ["recover-preparation", () => recoverPreparationAction(run, start)],
];

for (const [name, build] of BUILT) {
  test(`the installed Archon's help allows the ${name} command that is built for it`, { skip }, () => {
    const args = build();
    const help = run("archon", [...args.slice(0, 2), "--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.deepEqual(shapeProblems(args, help.stdout), []);
  });
}
