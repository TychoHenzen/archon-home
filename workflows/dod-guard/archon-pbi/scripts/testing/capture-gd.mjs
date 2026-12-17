// write-off's capture script, for the tests of the render check's shot keys.
// write-off-capture.gd is a verbatim copy of TychoHenzen/write-off's
// tools/godot-capture/capture.gd at its main commit c637920d8eb5, so the tests
// hold the reader to the real tool and not to a model of it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export const CAPTURE_GD = readFileSync(new URL("./write-off-capture.gd", import.meta.url), "utf8");

// What that script reads: the keys of a shot, and of its wreck and its rock.
export const WRITE_OFF_KEYS = {
  "": ["beside_wreck", "eye", "hold", "name", "press", "rock", "ship_frame", "shuttle", "target", "wait", "wreck"],
  rock: ["at", "radius"],
  wreck: ["at", "spin", "velocity"],
};

const BEFORE_PRESS = /^(\s*)await _press\(/mu;

// The script with a line that reads awake_seconds, as the pull request of
// TychoHenzen/write-off#145 wrote its own.
export function withAwake(script) {
  const added = script.replace(BEFORE_PRESS, '$1var awake = s.get("awake_seconds", 0.0)\n$&');
  assert.notEqual(added, script, "the script has the line the key is added before");
  return added;
}
