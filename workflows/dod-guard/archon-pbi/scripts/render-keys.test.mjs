// The render check refuses a shot that uses a key the default branch's capture
// tool does not know (archon-home #179). These tests run render-cli.mjs's
// capture command, with a stand-in capture tool for Godot.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { shotFile } from "./render.mjs";
import { readRefusals } from "./shot-refusal.mjs";
import { CAPTURE_GD, withAwake } from "./testing/capture-gd.mjs";
import { captureRun } from "./testing/capture-run.mjs";

const wave = (name, extra = {}) => ({ name, examples: ["E1"], press: ["dev_tired_mild"], ...extra });
const nothingRendered = (dir) => ["before", "after", "shots.json"].every((name) => !existsSync(join(dir, name)));
const unknown = "a key the default branch's capture tool does not know.";
const asked = (shot, key) => `The shot \`${shot}\` asked for ${key}, ${unknown}`;

// E1
test("capture stops before it renders, and names each shot that uses a key the tool does not know", (t) => {
  const { dir, capture } = captureRun(t);
  const mild = wave("mild-wave", { awake_seconds: 60 });
  const run = capture([mild, wave("heavy-wave", { awake_seconds: 900 }), wave("steady")]);
  assert.equal(run.status, 2, run.stdout);
  assert.equal(run.stderr.includes(asked("mild-wave", "`awake_seconds`")), true, run.stderr);
  assert.equal(run.stderr.includes(asked("heavy-wave", "`awake_seconds`")), true, run.stderr);
  assert.equal(run.stderr.includes("`steady`"), false, "the shot with known keys is not named");
  assert.match(run.stderr, /debug input action through `press`/u);
  assert.equal(nothingRendered(dir), true, "no frame was rendered on either side");
});

// E2
test("capture refuses a key inside another key, and names the shot, the key and the key that holds it", (t) => {
  const { dir, capture } = captureRun(t);
  const run = capture([wave("tumble-start", { wreck: { at: [0, 0, 0], mass: 4000 } }), wave("steady")]);
  assert.equal(run.status, 2, run.stdout);
  assert.equal(run.stderr.includes(asked("tumble-start", "`mass` inside `wreck`")), true, run.stderr);
  assert.equal(nothingRendered(dir), true);
});

// Keeps: a shots file with only known keys renders as now, with its examples
// list, and the same commit and shots give byte-identical frames.
test("capture renders a shots file with only known keys, and renders it again to the same frames", (t) => {
  const { dir, capture } = captureRun(t);
  const wreck = { at: [0, 0, 0], spin: [0, 1, 0], velocity: [0, 0, 0] };
  const shots = [wave("steady", { wreck, eye: [0, 4, 22] })];
  const first = capture(shots);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^steady \(E1\): before .*00-steady\.png, after .*00-steady\.png, changed$/mu);
  const frame = join(dir, "after", shotFile(0, "steady"));
  const bytes = readFileSync(frame);
  assert.equal(capture(shots).status, 0);
  assert.equal(readFileSync(frame).equals(bytes), true, "the same shots give the same bytes");
  assert.equal(existsSync(join(dir, "refused.json")), false, "nothing was refused");
});

test("capture refuses a key until the default branch's tool reads it, and then renders it", (t) => {
  const shots = [wave("mild-wave", { awake_seconds: 60 })];
  assert.equal(captureRun(t).capture(shots).status, 2);
  assert.equal(captureRun(t, withAwake(CAPTURE_GD)).capture(shots).status, 0);
});

test("capture keeps each refusal of the run for the comment, though the render that follows has none", (t) => {
  const { dir, capture } = captureRun(t);
  const mild = { shot: "mild-wave", path: ["awake_seconds"] };
  assert.equal(capture([wave("mild-wave", { awake_seconds: 60 })]).status, 2);
  assert.equal(capture([wave("mild-wave", { awake_seconds: 60 }), wave("t", { wreck: { mass: 1 } })]).status, 2);
  assert.equal(capture([wave("mild-wave")]).status, 0);
  assert.deepEqual(readRefusals(join(dir, "refused.json")), [mild, { shot: "t", path: ["wreck", "mass"] }]);
});
