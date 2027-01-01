import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { git } from "./refs.mjs";

export const GATE = "packages/quality-guard/skills/quality-refactor/scripts/quality-pr-gate.mjs";

export class ToolExitError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function toolFailure({ result, tool, args, detail }) {
  const message = `${tool} ${args[0]} failed: ${detail || `exit ${result.status}`}`;
  return result.error || result.signal ? new Error(message) : new ToolExitError(message, result.status);
}

export function runTool(repo, tool, args) {
  const result = spawnSync(tool, args, {
    cwd: repo, encoding: "utf8", windowsHide: true, timeout: 120_000,
  });
  const detail = result.error?.message ||
    [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
  if (result.status !== 0) {
    throw toolFailure({ result, tool, args, detail });
  }
  return result.stdout.trim();
}

export function withTree(repo, sha, action) {
  const dir = mkdtempSync(join(tmpdir(), "archon-verify-pack-"));
  const path = join(dir, "tree");
  try {
    git(repo, ["worktree", "add", "-q", "--detach", path, sha]);
    return action(path);
  } finally {
    if (existsSync(path)) git(repo, ["worktree", "remove", "--force", path]);
    rmdirSync(dir);
  }
}

export function packwizPath(env = process.env) {
  const name = process.platform === "win32" ? "packwiz.exe" : "packwiz";
  const path = (env.PATH ?? "").split(delimiter).filter(Boolean)
    .map(dir => join(dir, name)).find(existsSync);
  if (!path) throw new Error("Missing Packwiz on PATH; install the version pinned in the pack's CI");
  return path;
}

export function verifyPackwiz(repo, pin, tool) {
  const metadata = runTool(repo, "go", ["version", "-m", tool]);
  if (!metadata.split("\n").some(line =>
    /^\s*mod\s+github\.com\/packwiz\/packwiz\s+/u.test(line) &&
    line.split(/\s+/u).some(field => field.endsWith(`-${pin}`)))) {
    throw new Error(`Packwiz binary provenance does not match CI pin ${pin}`);
  }
}

export const dodGuardRepo = (env = process.env) => env.ARCHON_QUALITY_GUARD_REPO ??
  join(homedir(), ".archon", "workspaces", "TychoHenzen", "dod-guard", "source");
