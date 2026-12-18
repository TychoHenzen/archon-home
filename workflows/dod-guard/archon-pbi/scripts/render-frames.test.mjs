// A frame that holds no picture stops the render check (archon-home #201). A
// full disk leaves frames of 0 bytes or cut short, and the check used to list
// them as saved and changed. These tests run render-cli.mjs's capture command
// with a stand-in capture tool, and its finish node on a run folder.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { brokenFrames, pairsOf, shotFile, wholeFrame } from "./render.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { captureRun } from "./testing/capture-run.mjs";
import { cutShortFrame, pngFrame } from "./testing/frames.mjs";
import { renderFrames, renderRun, SHOT } from "./testing/render-run.mjs";

const shot = (name) => ({ name, examples: ["E1"], press: ["dev_tired_mild"] });
const seven = ["a-start", "b-wide", "c-rim", "d-dock", "beam-meets-hull-close", "e-end", "f-last"].map(shot);

// E1
test("capture stops on an empty after frame, names the shot and a full disk, and lists no changed line", (t) => {
  const { repo, fillDisk, capture } = captureRun(t);
  fillDisk(repo, { "beam-meets-hull-close": "empty" });
  const run = capture(seven);
  assert.notEqual(run.status, 0, "the capture command exits with an error");
  const named = /the after frame of the shot beam-meets-hull-close .*04-beam.*\.png\) is empty or cut short/u;
  assert.match(run.stderr, named);
  assert.match(run.stderr, /A full disk can cause this/u);
  assert.equal(run.stdout.includes("changed"), false, run.stdout);
});

// E2
test("capture stops on an empty before frame and names the shot and its before frame", (t) => {
  const { baseDir, fillDisk, capture } = captureRun(t);
  fillDisk(baseDir, { "hull-at-dock": "empty" });
  const run = capture([shot("hull-at-dock")]);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /the before frame of the shot hull-at-dock .* is empty or cut short/u);
  assert.equal(run.stderr.includes("after frame"), false, "the real after frame is not named");
  assert.equal(run.stdout.includes("changed"), false);
});

// E4
test("capture stops on a frame cut short like on an empty one", (t) => {
  const { repo, fillDisk, capture } = captureRun(t);
  fillDisk(repo, { "beam-meets-hull-close": "short" });
  const run = capture([shot("beam-meets-hull-close")]);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /the after frame of the shot beam-meets-hull-close .* is empty or cut short/u);
  assert.equal(run.stdout.includes("changed"), false);
});

// E3
test("render finish stops on an empty frame, names the shot, and posts no verdict", (t) => {
  const { folder, finish } = renderRun(t);
  renderFrames(folder);
  writeFileSync(join(folder, "after", shotFile(0, SHOT.name)), "");
  const gh = fakeGh(folder);
  const shown = { id: "E1", verdict: "shown", shots: [SHOT.name], reason: "a wave on screen" };
  const done = finish({ show: { outcome: "advanced", summary: "s" }, look: { examples: [shown] } }, gh.env);
  assert.equal(done.outcome, "blocked");
  assert.match(done.blocked, /the after frame of the shot start .* is empty or cut short/u);
  assert.equal(gh.calls().length, 0, "no verdict is posted");
});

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
