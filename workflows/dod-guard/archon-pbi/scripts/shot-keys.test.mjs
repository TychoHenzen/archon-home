import assert from "node:assert/strict";
import { test } from "node:test";
import { readShotKeys } from "./shot-keys.mjs";
import { CAPTURE_GD, WRITE_OFF_KEYS, withAwake } from "./testing/capture-gd.mjs";

test("readShotKeys finds the keys of a shot, and of the keys that hold keys, in write-off's own capture script", () => {
  assert.deepEqual(readShotKeys(CAPTURE_GD), WRITE_OFF_KEYS);
});

test("readShotKeys reads a key as soon as the script reads it", () => {
  const keys = readShotKeys(withAwake(CAPTURE_GD));
  assert.deepEqual(keys[""], [...WRITE_OFF_KEYS[""], "awake_seconds"].sort());
  assert.deepEqual(keys.wreck, WRITE_OFF_KEYS.wreck);
});

const SCRIPT = [
  "var shots := []",
  "func _ready():",
  '\tshots = JSON.parse_string(text)  # a comment about s.comment_key',
  "func _run():",
  "\tfor s in shots:",
  '\t\tif s.has("has_key"):',
  '\t\t\tprint(s.get("get_key", 3), s["index_key"], s.dot_key, s.size())',
  '\t\tvar name = "%02d-%s.png" % [i, s.get("name", "shot")]',
  "\t\t_deep(s.outer)",
  "\t\t_other(bay, s)",
  "func _deep(o):",
  '\treturn o.has("inner") and _deeper(o.get("inner", {}), 1)',
  "func _deeper(d, n):",
  "\treturn d.leaf",
  "func _other(bay, shot):",
  "\treturn shot.from_a_helper + bay.not_a_shot_key",
].join("\n");

test("readShotKeys reads each way a script takes a key, and follows a key into the function it is passed to", () => {
  assert.deepEqual(readShotKeys(SCRIPT), {
    "": ["dot_key", "from_a_helper", "get_key", "has_key", "index_key", "name", "outer"],
    outer: ["inner"],
    "outer.inner": ["leaf"],
  });
});

test("readShotKeys stops following a function that hands its own key on without end", () => {
  const lines = ["var shots = JSON.parse_string(t)", "func _run():", "\tfor s in shots:", "\t\t_walk(s)"];
  const script = [...lines, "func _walk(n):", "\t_walk(n.next)", ""].join("\n");
  const keys = readShotKeys(script);
  assert.deepEqual(keys[""], ["next"]);
  assert.equal(Object.keys(keys).length <= 5, true, "the walk ends at a depth limit");
});

test("readShotKeys says what it could not follow, so the check never guesses what a tool knows", () => {
  assert.throws(() => readShotKeys("func _run():\n\tpass\n"), /never fills a list of shots with JSON\.parse_string/u);
  const unused = "var shots = JSON.parse_string(t)\nfunc _run():\n\tpass\n";
  assert.throws(() => readShotKeys(unused), /never loops over shots/u);
  const silent = "var shots = JSON.parse_string(t)\nfunc _run():\n\tfor s in shots:\n\t\tpass\n";
  assert.throws(() => readShotKeys(silent), /reads no key of a shot/u);
});
