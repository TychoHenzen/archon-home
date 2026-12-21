// What the render check says about a refused shot on the issue (archon-home
// #179), and where the keys it refuses by come from.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { BASE_PREFIX, mountTool, RENDER_PROFILES, sweepBases, toolKeys } from "./render.mjs";
import { readShotKeys } from "./shot-keys.mjs";
import { refusalOf } from "./shot-refusal.mjs";
import { CAPTURE_GD, withAwake } from "./testing/capture-gd.mjs";
import { PROFILE, STAND_IN_TOOL } from "./testing/capture-run.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { renderFrames, renderRun } from "./testing/render-run.mjs";

const MILD = { shot: "mild-wave", path: ["awake_seconds"] };
const show = { outcome: "advanced", summary: "s" };
const reply = (id, verdict) => ({ show, look: { examples: [{ id, ...verdict }] } });

// The run's folder holds the refusal that capture recorded, and finish posts
// the verdict through a fake gh. Returns what finish answered and posted.
function finished(t, verdict) {
  const { folder, finish } = renderRun(t);
  renderFrames(folder);
  writeFileSync(join(folder, "refused.json"), JSON.stringify([MILD]));
  const gh = fakeGh(folder);
  const done = finish(reply("E1", verdict), gh.env);
  return { done, text: gh.calls()[0].files["--body-file"] };
}

// E3
test("render finish names the refused shot and key in the comment that holds the build back", (t) => {
  const { done, text } = finished(t, { verdict: "missing", shots: ["start"], reason: "the frame shows no wave" });
  assert.equal(done.outcome, "blocked");
  assert.match(text, /^<!-- pbi-render held -->\n/u);
  assert.equal(text.includes("The render check held the build back"), true);
  assert.equal(text.includes(refusalOf(MILD)), true, text);
  assert.match(text, /The shot `mild-wave` asked for `awake_seconds`, a key the default branch's capture tool does/u);
});

test("render finish names the refused shot and key in the comment of a build that passes", (t) => {
  const { done, text } = finished(t, { verdict: "shown", shots: ["start"], reason: "a wave on screen" });
  assert.equal(done.outcome, "ready");
  assert.match(text, /^<!-- pbi-render passed -->\n/u);
  assert.equal(text.includes(`- ${refusalOf(MILD)}`), true, text);
});

// Keeps: the tool that judges a build is not one the build can change. The
// branch of #145 added awake_seconds to its own capture script, and the
// default branch's tool still does not know it.
test("the keys come from the default branch's tool, never from the branch's own script", (t) => {
  const repo = initRepo(t, "render-comment-main-");
  git(repo, ["checkout", "-q", "-b", "main"]);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, PROFILE.tool), STAND_IN_TOOL);
  writeFileSync(join(repo, PROFILE.reader), CAPTURE_GD);
  commitAll(repo, "the tool");
  git(repo, ["checkout", "-q", "-b", "codex/145-tiredness"]);
  writeFileSync(join(repo, PROFILE.reader), withAwake(CAPTURE_GD));
  commitAll(repo, "the branch adds a key to its own tool");
  const toolDir = join(scratch(t, "render-comment-mount-"), `${BASE_PREFIX}145-tool`);
  t.after(() => sweepBases(repo));
  mountTool(repo, toolDir, "main", PROFILE.tool);
  assert.equal(toolKeys(PROFILE, toolDir, "main")[""].includes("awake_seconds"), false);
  assert.equal(readShotKeys(readFileSync(join(repo, PROFILE.reader), "utf8"))[""].includes("awake_seconds"), true);
});

test("toolKeys says plainly when the default branch has no reader script, or one it cannot follow", (t) => {
  const toolDir = scratch(t, "render-comment-reader-");
  mkdirSync(join(toolDir, "tools"));
  const keys = () => toolKeys(PROFILE, toolDir, "origin/main");
  assert.throws(keys, /origin\/main has no tools\/capture\.gd, the script that says/u);
  writeFileSync(join(toolDir, PROFILE.reader), "extends Node\n");
  assert.throws(keys, /reads its shots in a way the render check cannot follow \(it never fills/u);
  assert.equal(RENDER_PROFILES["TychoHenzen/write-off"].reader, "tools/godot-capture/capture.gd");
});
