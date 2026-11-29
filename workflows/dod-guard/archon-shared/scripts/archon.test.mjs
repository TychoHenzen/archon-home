import assert from "node:assert/strict";
import { test } from "node:test";
import { archonJson } from "./archon.mjs";

const ok = (stdout) => ({ status: 0, stdout: JSON.stringify(stdout), stderr: "" });
const nope = (stderr) => ({ status: 1, stdout: "", stderr });

test("archonJson reads Archon's ok:false as a failure whatever the exit code, and names its error", () => {
  const badLimit = { status: 0, stdout: JSON.stringify({ ok: false, error: "--limit must be a positive integer" }), stderr: "" };
  assert.throws(() => archonJson(() => badLimit, ["workflow", "runs"]), /archon workflow runs failed: --limit must be a positive integer/u);
  const notGit = { status: 1, stdout: JSON.stringify({ ok: false, error: "Error: Not in a git repository." }, null, 2), stderr: "" };
  assert.throws(() => archonJson(() => notGit, ["workflow", "runs"]), /failed: Error: Not in a git repository\./u);
  assert.throws(() => archonJson(() => nope("boom"), ["workflow", "get"]), /archon workflow get failed: boom/u);
  assert.deepEqual(archonJson(() => ok({ runs: [] }), ["workflow", "runs"]), { runs: [] });
});

test("archonJson keeps Archon's own error text apart from a reply it could not read", () => {
  const unknown = { status: 1, stdout: JSON.stringify({ ok: false, runId: "r-1", error: "not_found" }), stderr: "" };
  assert.throws(() => archonJson(() => unknown, ["workflow", "get", "r-1"]), (error) => error.archonError === "not_found");
  assert.throws(() => archonJson(() => nope("boom"), ["workflow", "get", "r-1"]), (error) => error.archonError === null);
  assert.throws(() => archonJson(() => ({ status: 0, stdout: "not json", stderr: "" }), ["workflow", "get"]), (error) => error.archonError === null);
});
