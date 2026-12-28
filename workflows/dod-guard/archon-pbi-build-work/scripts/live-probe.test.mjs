import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("./live-probe.mjs", import.meta.url));
const workflow = readFileSync(new URL("../../archon-home-branch-probe/archon-home-branch-probe.yaml", import.meta.url), "utf8");
const revision = "ddeb043bd392386ff01beb67bf36585056a93570";

function target(mode, branchRevision = revision) {
  return spawnSync(process.execPath, [script, "target", `--mode=${mode}`, `--revision=${branchRevision}`], {
    encoding: "utf8",
  });
}

test("the live probe target reports the branch revision and success result", () => {
  const result = target("success");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { revision, result: "branch probe passed" });
});

test("the live probe target rejects controlled input with the expected failure", () => {
  const result = target("reject");
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`probe input rejected.*${revision}`, "u"));
});

test("the live probe target refuses to report an incomplete branch revision", () => {
  const result = target("success", "ddeb043");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /revision must be a full Git commit SHA/u);
});

test("the live workflow passes Archon's mode and revision inputs to its target", () => {
  assert.match(workflow, /--mode="\$INPUTS_MODE".*--revision="\$INPUTS_REVISION"/u);
});
