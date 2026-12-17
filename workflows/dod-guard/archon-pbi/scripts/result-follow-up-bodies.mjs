// Reading and writing the body of an issue or a pull request when a result's
// line leaves its checklist for a follow-up (#163). A `target` is
// { repository, kind, number }, where `kind` is "issues" or "pulls".
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { withoutLine } from "./result-follow-up-checklist.mjs";
import { withOutOfScope } from "./result-follow-up-section.mjs";

const NAMES = { issues: "issue", pulls: "pull request" };

export function readBody(run, { repository, kind, number }) {
  const what = `reading ${NAMES[kind]} #${number}`;
  return ghJson(run, ["api", `repos/${repository}/${kind}/${number}`], what).body ?? "";
}

// The body goes in a file, because a long one passes Windows' command-line
// limit.
function writeBody(run, { repository, kind, number, body, scratch }) {
  const file = join(scratch, `${kind}-${number}-body.json`);
  writeFileSync(file, JSON.stringify({ body }));
  const endpoint = `repos/${repository}/${kind}/${number}`;
  ghJson(run, ["api", "-X", "PATCH", endpoint, "--input", file], `editing the body of ${NAMES[kind]} #${number}`);
}

// Takes the result's line off the target's checklist, and adds `bullet` to
// its `## Out of scope` when there is one. The body is written back only
// when the line was there. Returns whether it was.
export function takeLine(run, target, { words, bullet, scratch }) {
  const { body, text } = withoutLine(readBody(run, target), words);
  if (text === null) {
    return false;
  }
  writeBody(run, { ...target, body: bullet === undefined ? body : withOutOfScope(body, bullet), scratch });
  return true;
}
