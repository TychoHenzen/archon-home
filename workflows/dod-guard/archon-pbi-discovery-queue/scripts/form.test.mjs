import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PLAYER_BODY_LIMIT, PLAYER_PART_LIMITS } from "./decisions.mjs";

const form = readFileSync(new URL("../../archon-pbi-discovery-work/commands/decide.md", import.meta.url), "utf8")
  .replace(/\r\n/gu, "\n")
  .replace(/\s+/gu, " ");

// E3: the session that writes a player issue can only aim for a limit it is told.
test("E3: the form states the limit of each part of a player write-up, of the whole issue, and that a longer one waits", () => {
  const { idea, context, questions } = PLAYER_PART_LIMITS;
  assert.match(form, new RegExp(`\`idea\` takes at most ${idea} characters`, "u"));
  assert.match(form, new RegExp(`\`context\` at most ${context}, and \`questions\` at most ${questions} together`, "u"));
  assert.match(form, new RegExp(`may not pass ${PLAYER_BODY_LIMIT} characters`, "u"));
  assert.match(form, /A longer one is not filed: its records stay undecided and wait a day/u);
});

test("the policy the session reads gives the same limits", () => {
  const policy = readFileSync(new URL("../policy.md", import.meta.url), "utf8").replace(/\s+/gu, " ");
  const { idea, context, questions } = PLAYER_PART_LIMITS;
  const text = `filed at ${PLAYER_BODY_LIMIT} characters or less`;
  assert.ok(policy.includes(text) && policy.includes(`\`idea\` to ${idea} characters, \`context\` to ${context} and the open questions to ${questions}`));
});
