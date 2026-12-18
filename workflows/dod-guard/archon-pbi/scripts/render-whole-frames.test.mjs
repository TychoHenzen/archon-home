// The unit side of #201: pairsOf and wholeFrame on frames that hold no picture.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { brokenFrames, pairsOf, shotFile, wholeFrame } from "./render.mjs";
import { cutShortFrame, pngFrame } from "./testing/frames.mjs";

test("pairsOf counts a pair with an empty or cut-short frame on either side as not present and not changed", (t) => {
  const dir = scratch(t, "frames-");
  const shots = [{ name: "empty-after" }, { name: "empty-before" }, { name: "short-after" }, { name: "real" }];
  for (const side of ["before", "after"]) {
    mkdirSync(join(dir, side));
  }
  const put = (side, index, bytes) => writeFileSync(join(dir, side, shotFile(index, shots[index].name)), bytes);
  put("before", 0, pngFrame("a"));
  put("after", 0, "");
  put("before", 1, "");
  put("after", 1, pngFrame("a"));
  put("before", 2, pngFrame("a"));
  put("after", 2, cutShortFrame("a"));
  put("before", 3, pngFrame("a"));
  put("after", 3, pngFrame("b"));
  const pairs = pairsOf(dir, shots);
  assert.deepEqual(
    pairs.map(({ present, changed, broken }) => [present, changed, broken]),
    [
      [false, false, ["after"]],
      [false, false, ["before"]],
      [false, false, ["after"]],
      [true, true, []],
    ],
  );
  assert.match(brokenFrames(pairs), /empty-after.*empty-before.*short-after/u);
  assert.equal(brokenFrames(pairs.slice(3)), "");
});

test("wholeFrame wants the PNG signature and the IEND chunk at the end", (t) => {
  const dir = scratch(t, "whole-");
  const file = join(dir, "f.png");
  const whole = (bytes) => {
    writeFileSync(file, bytes);
    return wholeFrame(file);
  };
  assert.equal(whole(pngFrame("x")), true);
  assert.equal(whole(""), false);
  assert.equal(whole(cutShortFrame("a long picture")), false);
  assert.equal(whole("frame a"), false);
});
