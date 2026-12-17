import assert from "node:assert/strict";
import { test } from "node:test";
import { readShotKeys } from "./shot-keys.mjs";

// A script that loops over its shots, reads each shot's name, and then runs
// `lines` for the shot. A line that starts with a tab belongs to the line above.
const loopScript = (lines) =>
  ["var shots = JSON.parse_string(t)", "func _run():", "\tfor s in shots:", '\t\ts.has("name")']
    .concat(lines.map((line) => `\t\t${line}`))
    .join("\n") + "\n";

const AWAKE = { "": ["awake_seconds", "name"] };
const WRECK_AT = { "": ["name", "wreck"], wreck: ["at"] };
const PRESS = { "": ["name", "press"] };

const FOLLOWED = [
  ["a shot bound to another variable", ["var t = s", 't.get("awake_seconds")'], AWAKE],
  ["a shot bound with a type", ["var t: Dictionary = s", 't.has("eye")'], { "": ["eye", "name"] }],
  ["a key's value bound to a variable", ["var w = s.wreck", 'w.has("at")'], WRECK_AT],
  ["a key read by get, bound with :=", ['var w := s.get("wreck", {})', 'w.has("at")'], WRECK_AT],
  ["a bound key that holds no dictionary", ['var a = s.get("awake_seconds", 0.0)', "print(a)"], AWAKE],
  ["a list read from a key, looped over", ['for action in s.get("press", []):', "\tprint(action)"], PRESS],
  ["an element of a list and a count", ['print(s.get("press", [])[0], s.size())'], PRESS],
];

for (const [what, lines, keys] of FOLLOWED) {
  test(`readShotKeys follows ${what}, so it lists every key and does not throw`, () => {
    assert.deepEqual(readShotKeys(loopScript(lines)), keys);
  });
}

// What the script does with the shot, and so what the error must name: the
// first line, which is the use the reader cannot follow.
const LOST = [
  ["a loop over the shot", ["for k in s:", "\tprint(s[k])"]],
  ["keys() of the shot", ["for k in s.keys():", "\tprint(k)"]],
  ["values() of the shot", ["for v in s.values():", "\tprint(v)"]],
  ["a key read through a variable by get", ["print(s.get(k))"]],
  ["a key tested through a variable", ["if s.has(k):", "\tpass"]],
  ["a key indexed through a variable", ["print(s[k])"]],
  ["a key read from a key in one expression", ["print(s.wreck.at)"]],
  ["a key read from a get in one expression", ['print(s.get("wreck", {}).get("at", 0))']],
  ["the shot passed to a function outside the script", ["print(s)"]],
  ["the shot passed to a method", ["bay.add_shot(s)"]],
  ["the shot returned", ["return s"]],
  ["a method that copies the shot", ["var copy = s.duplicate()"]],
  ["a key in single quotes", ["print(s.get('awake_seconds'))"]],
];

for (const [what, lines] of LOST) {
  test(`readShotKeys throws on ${what}, and names the line, so the check never lists a partial set of keys`, () => {
    const message = (error) => error.message.includes("`s` in `_run`") && error.message.includes(`\`${lines[0]}\``);
    assert.throws(() => readShotKeys(loopScript(lines)), message);
  });
}

test("readShotKeys names the function that holds a use it cannot follow", () => {
  const script = [
    ...["var shots = JSON.parse_string(t)", "func _run():", "\tfor s in shots:", "\t\t_look(s)"],
    ...["func _look(shot):", '\tif shot.has("name"):', "\t\tprint(shot.keys())"],
  ].join("\n");
  assert.throws(() => readShotKeys(script), /`shot` in `_look` as `print\(shot\.keys\(\)\)`/u);
});

test("readShotKeys leaves a value it reads no key of alone, since that value may be a list", () => {
  const script = [
    ...["var shots = JSON.parse_string(t)", "func _run():", "\tfor s in shots:", '\t\t_each(s.get("press", []))'],
    ...["func _each(list):", "\tfor item in list:", "\t\tprint(item, list.size())"],
  ].join("\n");
  assert.deepEqual(readShotKeys(script), { "": ["press"] });
});
