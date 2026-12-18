import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PLAYER_BODY_LIMIT, PLAYER_PART_LIMITS } from "./decisions.mjs";

const flat = (url) => readFileSync(url, "utf8").replace(/\r\n/gu, "\n").replace(/\s+/gu, " ");
const form = flat(new URL("../../archon-pbi-discovery-work/commands/decide.md", import.meta.url));
const { idea, context, questions } = PLAYER_PART_LIMITS;

// E3: the session that writes a player issue can only aim for a limit it is told.
test("E3: the form states each part's limit, the whole issue's, and that a longer write-up waits", () => {
  assert.match(form, new RegExp(`\`idea\` takes at most ${idea} characters`, "u"));
  const parts = `\`context\` at most ${context}, and \`questions\` at most ${questions} together`;
  assert.match(form, new RegExp(parts, "u"));
  // The combined-issue sentence also says "may not pass", so the match is
  // anchored to the player sentence: dropping that one must fail this test.
  const whole = `found-by line, may not pass ${PLAYER_BODY_LIMIT} characters`;
  assert.match(form, new RegExp(whole, "u"));
  assert.match(form, /A longer one is not filed: its records stay undecided and wait a day/u);
});

test("the policy the session reads gives the same limits", () => {
  const policy = flat(new URL("../policy.md", import.meta.url));
  const parts = `\`idea\` to ${idea} characters, \`context\` to ${context} and the open questions to ${questions}`;
  assert.ok(policy.includes(`filed at ${PLAYER_BODY_LIMIT} characters or less`));
  assert.ok(policy.includes(parts));
});
