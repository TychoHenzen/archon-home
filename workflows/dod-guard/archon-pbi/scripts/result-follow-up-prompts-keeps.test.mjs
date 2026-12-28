// #163 Keeps: what the commands still tell a session after they learned to
// move an after-merge line to a follow-up.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as text from "./testing/prompt-text.mjs";

const { folded, mentions, section, stageText } = text;
const refine = () => section(text.REFINE, text.REFINE_SECTION);
const submit = () => section(text.SUBMIT, text.SUBMIT_SECTION);

test("Keeps: a Measured line that a command prints at the head commit is still run and judged", () => {
  mentions(folded(text.SUBMIT), [
    "run the command on its line at the head commit. Its output is the evidence and must fall within the bound",
  ]);
  mentions(submit(), [
    "prints a value outside the bound, the criterion has failed: leave it unchecked, name it in `summary`",
    "and never move it",
  ]);
  mentions(refine(), [
    "It stays a `Measured:` line when a command prints it at that commit",
    "When you cannot tell which a result is, treat it as one a command prints at the commit, so the line stays.",
  ]);
  mentions(folded(text.IMPLEMENT), [
    "A `Measured:` criterion names a command and a bound. Run the command before and after your change",
    "and keep the bound exactly as the issue states it.",
  ]);
});

test("Keeps: no stage loosens or drops a result the request states", () => {
  mentions(refine(), [
    "The owner's bound goes to the follow-up unchanged. Never shorten, loosen or drop it",
    "declare `blocked` and put the question for the owner in `question`",
  ]);
  mentions(folded(text.REFINE), ["do not loosen it or leave it out: declare `blocked`"]);
  mentions(submit(), [
    "word for word, and do not ask the owner",
    "`words` (the bound as the line states it, on one line, word for word",
    "leave the line unchecked and name it in `summary`",
  ]);
});

test("Keeps: a look is never a Measured line, and is never moved to a follow-up", () => {
  mentions(refine(), ["A look is neither: it is never a `Measured:` line and never moves to a follow-up"]);
  mentions(folded(text.REFINE), [
    "A `Measured:` line is for a number that a command prints at the pull request's newest commit,",
    "never for how the game looks",
  ]);
  mentions(submit(), ["A look is never a `Measured:` line, so it is never moved."]);
});

// Every call of the script in a command names a command and options that the
// script takes, so a session never starts it in a way it refuses.
const CALL = /result-follow-up-file\.mjs" (\S+)((?: --[\w-]+=\S+)*)/gu;
const OPTIONS = { repository: true, issue: true, spec: true, pull: false };
// The refine command's call stands in its guidance, which a session reads.

test("every call of the follow-up script in a command is one the script takes", () => {
  const callsIn = (path) => [...stageText(path).matchAll(CALL)].map((match) => ({ path, match }));
  const calls = [text.REFINE, text.SUBMIT].flatMap(callsIn);
  assert.ok(calls.length >= 2, "both commands call the script");
  for (const { path, match } of calls) {
    assert.ok(["file", "move"].includes(match[1]), `${path} runs an unknown command ${match[1]}`);
    const given = [...match[2].matchAll(/--([\w-]+)=/gu)].map((option) => option[1]);
    assert.deepEqual(given.filter((name) => !Object.hasOwn(OPTIONS, name)), [], `${path} passes an unknown option`);
    const missing = Object.keys(OPTIONS).filter((name) => OPTIONS[name] && !given.includes(name));
    assert.deepEqual(missing, [], `${path} leaves out an option`);
  }
});
