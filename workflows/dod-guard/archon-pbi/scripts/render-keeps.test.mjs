// What the render check keeps doing after #201: a missing frame still stops
// the verdict, and a capture tool that fails still throws with its output.
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { shotFile } from "./render.mjs";
import { captureRun } from "./testing/capture-run.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { renderFrames, renderRun, SHOT } from "./testing/render-run.mjs";

const shot = (name) => ({ name, examples: ["E1"], press: ["dev_tired_mild"] });

// Keeps: a missing frame still stops the verdict.
test("render finish stops on a missing frame, names the shot, and posts no verdict", (t) => {
  const { folder, finish } = renderRun(t);
  renderFrames(folder);
  rmSync(join(folder, "after", shotFile(0, SHOT.name)));
  const gh = fakeGh(folder);
  const shown = { id: "E1", verdict: "shown", shots: [SHOT.name], reason: "a wave on screen" };
  const done = finish({ show: { outcome: "advanced", summary: "s" }, look: { examples: [shown] } }, gh.env);
  assert.equal(done.outcome, "blocked");
  assert.match(done.blocked, /The frames of start are missing\./u);
  assert.equal(gh.calls().length, 0, "no verdict is posted");
});

// Keeps: a capture tool that fails still throws with its output.
test("capture stops when the tool fails on the before frames and carries the tool's output", (t) => {
  const { baseDir, failTool, capture, dir } = captureRun(t);
  failTool(baseDir, "no display for the game window");
  const run = capture([shot("hull-at-dock")]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /rendering the before frames failed \(exit 1\):\s+no display for the game window/u);
  assert.equal(existsSync(join(dir, "frames.md")), false, "no frames are listed");
});

test("capture stops when the tool fails on the after frames and carries the tool's output", (t) => {
  const { repo, failTool, capture } = captureRun(t);
  failTool(repo, "out of video memory");
  const run = capture([shot("hull-at-dock")]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /rendering the after frames failed \(exit 1\):\s+out of video memory/u);
});
