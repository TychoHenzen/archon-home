// The session's command is the one place the queue judges a result, so it must
// keep to the owner's words: the follow-up's line is the standard, and a
// bound is never loosened (#162, Keeps: no stage loosens or drops a result the
// request states). The deterministic checks live in verdicts.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERDICTS } from "./verdicts.mjs";

const FILE = fileURLToPath(new URL("../../archon-pbi-follow-up-work/commands/judge.md", import.meta.url));
const COMMAND = readFileSync(FILE, "utf8").replaceAll("\r\n", "\n");

test("the judge follows the stage rules that hold a result to the owner's words", () => {
  assert.match(COMMAND, /"No one is watching" and "The owner's words are\nthe standard"/u);
  assert.match(COMMAND, /Do not loosen the line's bound/u);
});

test("the judge names every verdict the script accepts, and only those", () => {
  const named = [...COMMAND.matchAll(/^- `([a-z-]+)`:/gmu)].map(([, name]) => name);
  assert.deepEqual(named, [...VERDICTS]);
});

test("the judge writes one file and nothing on GitHub, so the script alone writes", () => {
  assert.match(COMMAND, /verdicts\.json/u);
  assert.match(COMMAND, /write nothing on GitHub/u);
});

test("the judge's pick of an excerpt matches the script's limit", () => {
  assert.match(COMMAND, /at most 1500 characters/u);
});
