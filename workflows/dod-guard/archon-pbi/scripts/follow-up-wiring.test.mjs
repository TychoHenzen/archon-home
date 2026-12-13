// The step's direction, which carries the resolver's follow-up after a wait
// (follow-up.mjs), reaches a session whichever way the step goes: every turn
// of a tdd build gets it, and a pending follow-up sends assess to its
// session, because a scripted pick could start a review or a merge, which
// never read a direction.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assess } from "./assess.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) =>
  readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");
const STEP = "archon-pbi-step/pbi-step.yaml";
const TDD = "archon-pbi-tdd-example";

// The lines of node `id` in a workflow's text, up to the next node.
function nodeOf(text, id) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  const isNode = (line, at) => at > start && /^\s*- id: /u.test(line);
  const next = lines.findIndex(isNode);
  return lines.slice(start, next === -1 ? undefined : next).join("\n");
}

test("E1 with a tdd build: every turn of the build gets the direction", () => {
  const example = nodeOf(read(STEP), "example");
  assert.match(example, /include: pbi-tdd-example/u);
  assert.match(example, /\n\s+note: "\$pick\.output\.note"/u);
  const turns = read(`${TDD}/pbi-tdd-example.yaml`);
  assert.match(turns, /\ninputs:\n(?:.*\n)*? {2}note:\n/u);
  assert.match(nodeOf(turns, "tester"), /\n\s+note: "\$INPUTS\.note"/u);
  for (const role of ["implementer", "refactorer"]) {
    assert.match(nodeOf(turns, role), /with: \*turn/u);
  }
  for (const role of ["tester", "implementer", "refactorer"]) {
    const command = read(`${TDD}/commands/tdd-${role}.md`);
    assert.match(command, /Direction for this build[^$]*\$INPUTS\.note/u);
  }
});

test("a pending follow-up sends assess to its session, which reads it", () => {
  const step = read(STEP);
  // route's follow-up is assigned to a variable, which the flag quotes.
  const assessRead = nodeOf(step, "assess-read");
  assert.match(assessRead, /\n\s+follow_up=\$route\.output\.follow_up\n/u);
  assert.ok(assessRead.includes('--follow-up="$follow_up"'));
  const session = nodeOf(step, "assess-session");
  assert.ok(session.includes('note: "$route.output.note"'));
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    throw new Error("assess read GitHub");
  };
  const inputs = { repository: "o/r", issue: "44", build: "tdd" };
  const result = assess({ ...inputs, answer: "0", "follow-up": "101" }, gh);
  assert.equal(result.by, "session");
  assert.match(result.reason, /the follow-up in comment 101 directs/u);
  assert.deepEqual(calls, [], "nothing is read for a scripted pick");
});
