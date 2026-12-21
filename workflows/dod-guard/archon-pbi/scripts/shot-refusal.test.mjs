import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { readRefusals, recordRefusals, refusalError, refusalLines, refusalOf, unknownKeys } from "./shot-refusal.mjs";
import { WRITE_OFF_KEYS } from "./testing/capture-gd.mjs";

const mild = { name: "mild-wave", examples: ["E1"], press: ["dev_tired_mild"], awake_seconds: 60 };
const heavy = { name: "heavy-wave", examples: ["E1"], awake_seconds: 900 };
const known = { name: "cockpit", examples: ["E2"], eye: [0, 4, 22], target: [0, 0, 0], wait: 20 };
const tumble = { name: "tumble-start", examples: ["E1"], wreck: { at: [0, 0, 0], mass: 4000 } };
const MISSING = "a key the default branch's capture tool does not know.";

// E1
test("unknownKeys names each shot that uses a key the tool does not know, and the key", () => {
  assert.deepEqual(unknownKeys([mild, heavy, known], WRITE_OFF_KEYS), [
    { shot: "mild-wave", path: ["awake_seconds"] },
    { shot: "heavy-wave", path: ["awake_seconds"] },
  ]);
});

// E2
test("unknownKeys names a key inside another key, with the shot and the key that holds it", () => {
  assert.deepEqual(unknownKeys([tumble, known], WRITE_OFF_KEYS), [{ shot: "tumble-start", path: ["wreck", "mass"] }]);
  assert.equal(refusalOf({ shot: "tumble-start", path: ["wreck", "mass"] }).includes("`mass` inside `wreck`"), true);
});

test("unknownKeys lets a key work once the tool reads it, and leaves the values of known keys alone", () => {
  const landed = { ...WRITE_OFF_KEYS, "": [...WRITE_OFF_KEYS[""], "awake_seconds"] };
  assert.deepEqual(unknownKeys([mild, heavy, known], landed), []);
  const shapes = { name: "odd", examples: ["E1"], eye: { x: 1 }, press: { a: 1 }, wait: null, wreck: [1], rock: "r" };
  assert.deepEqual(unknownKeys([shapes], WRITE_OFF_KEYS), [], "what a known key holds is not the check's to judge");
});

test("unknownKeys takes the check's own keys as known, and a key named like an object method as any other", () => {
  assert.deepEqual(unknownKeys([{ name: "a", examples: ["E1"] }], WRITE_OFF_KEYS), []);
  const odd = { name: "odd", examples: ["E1"], constructor: 1, wreck: { toString: 1 } };
  assert.deepEqual(unknownKeys([odd], WRITE_OFF_KEYS), [
    { shot: "odd", path: ["constructor"] },
    { shot: "odd", path: ["wreck", "toString"] },
  ]);
});

test("refusalError is one error that names every shot and key and says the way on", () => {
  const text = refusalError(unknownKeys([mild, heavy, tumble], WRITE_OFF_KEYS));
  assert.match(text, /^nothing was rendered/u);
  assert.equal(text.includes(`The shot \`mild-wave\` asked for \`awake_seconds\`, ${MISSING}`), true);
  assert.equal(text.includes(`The shot \`heavy-wave\` asked for \`awake_seconds\`, ${MISSING}`), true);
  assert.equal(text.includes(`The shot \`tumble-start\` asked for \`mass\` inside \`wreck\`, ${MISSING}`), true);
  assert.match(text, /debug input action through `press`/u);
  assert.match(text, /land the new key first in a pull request of its own/u);
  assert.match(text, /a build must not change the tool that judges it/u);
});

test("recordRefusals keeps every refusal of a run once, and refusalLines says nothing when there is none", (t) => {
  const file = join(scratch(t, "shot-refusal-"), "refused.json");
  const first = { shot: "mild-wave", path: ["awake_seconds"] };
  const second = { shot: "t", path: ["wreck", "mass"] };
  assert.deepEqual([readRefusals(file), refusalLines([])], [[], []]);
  recordRefusals(file, [first]);
  recordRefusals(file, [first, second]);
  assert.deepEqual(readRefusals(file), [first, second]);
  assert.equal(refusalLines(readRefusals(file)).includes(`- ${refusalOf(first)}`), true);
});
