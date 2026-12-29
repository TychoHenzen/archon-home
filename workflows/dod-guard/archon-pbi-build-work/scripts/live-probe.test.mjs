import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isolatedProbeEnv } from "./live-probe-support.mjs";

const script = fileURLToPath(new URL("./live-probe.mjs", import.meta.url));
const runner = readFileSync(new URL("./live-probe-run.mjs", import.meta.url), "utf8");
const workflow = readFileSync(
  new URL("../../archon-home-branch-probe/archon-home-branch-probe.yaml", import.meta.url),
  "utf8",
);
const revision = "ddeb043bd392386ff01beb67bf36585056a93570";

function target(mode, branchRevision = revision) {
  return spawnSync(process.execPath, [script, "target", `--mode=${mode}`, `--revision=${branchRevision}`], {
    encoding: "utf8",
  });
}

function invoke(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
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

test("the live probe rejects unknown options before starting a probe", () => {
  const result = invoke("target", "--mode=success", `--revision=${revision}`, "--revison=typo");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown option for target: --revison/u);
  assert.equal(result.stdout, "");
});

test("the live probe rejects positional and malformed arguments", () => {
  const positional = invoke("target", "success", `--revision=${revision}`);
  assert.equal(positional.status, 1);
  assert.match(positional.stderr, /invalid argument: success/u);

  const malformed = invoke("target", "--mode", `--revision=${revision}`);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /invalid argument: --mode/u);
});

test("the live probe rejects missing and duplicate options", () => {
  const missing = invoke("target", "--mode=success");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing required option: --revision/u);

  const duplicate = invoke("target", "--mode=success", "--mode=reject", `--revision=${revision}`);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /duplicate option: --mode/u);
});

test("the live probe rejects unknown run options before invoking Archon", () => {
  const result = invoke("run", "--pack=workflows/dod-guard", "--scratch=unused", "--clii=archon");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown option for run: --clii/u);
});

test("the live workflow passes Archon's mode and revision inputs to its target", () => {
  assert.match(
    workflow,
    /--mode="\$INPUTS_MODE".*--revision="\$INPUTS_REVISION"/u,
  );
});

test("the live probe copies every module its target imports", () => {
  assert.match(runner, /"live-probe\.mjs", "live-probe-run\.mjs", "live-probe-support\.mjs"/u);
});

test("the child CLI does not inherit the active build's run identity or paths", () => {
  const env = isolatedProbeEnv({
    PATH: "bin", SYSTEMROOT: "C:/Windows", ARCHON_HOME: "live", ARCHON_NODE_EXECUTION: "{}",
    WORKFLOW_ID: "parent", ARTIFACTS_DIR: "parent/artifacts", PACK_DIR: "parent/pack",
    INPUTS_BRANCH_PROBE: "true", DEFAULT_AI_ASSISTANT: "claude",
  }, "scratch");
  assert.deepEqual(env, { PATH: "bin", SYSTEMROOT: "C:/Windows", ARCHON_HOME: "scratch" });
});
