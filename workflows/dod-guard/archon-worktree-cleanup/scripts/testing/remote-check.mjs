import assert from "node:assert/strict";

function response(projects, failed) {
  return { status: 1, stdout: JSON.stringify({ ok: true, projects, totals: { failed } }), stderr: "" };
}

export const REPO = "C:\\fixture repo\\dod-guard";
export const errorOf = (repo) => `Command failed: git -C ${repo} ls-remote --quiet -- origin\ntimed out after 10000 ms`;
export const entries = (repo, count) => Array.from({ length: count }, (_, i) => ({
  branch: `archon/task-${i}`, error: errorOf(repo),
}));

function mergedProject(errors) {
  return { kind: "swept", result: {
    removed: [], skipped: [], errors: errors.map(({ branch, error }) => ({ branchName: branch, error })),
  } };
}

function staleProject(errors) {
  return {
    worktrees: errors.map(({ branch, error }) => ({ branchName: branch, outcome: "failed", reason: error })),
    unknownPlatform: [], containers: { errors: [] },
  };
}

export function provider(errors, merged = []) {
  const calls = [];
  const archon = (args) => {
    calls.push(args);
    const isMerged = args.includes("--merged");
    const source = isMerged ? merged : errors;
    const projects = [isMerged ? mergedProject(source) : staleProject(source)];
    return response(projects, source.length);
  };
  return { calls, archon };
}
export function readOnly(calls, result) {
  return (cwd, args, options) => {
    assert.equal(cwd, undefined);
    assert.deepEqual(args.slice(2), ["ls-remote", "--quiet", "--", "origin"]);
    assert.deepEqual(options, { timeout: 10000, attempts: 1 });
    calls.push(args[1]);
    return result;
  };
}

