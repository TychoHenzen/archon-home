// Runs tdd-cli.mjs for the tests that drive its commands in a checkout whose
// branch is on a bare origin. Its check command reads a turn's output from a
// file in the state folder (archon-home #123), so `check` writes that file
// where the check node puts it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../../archon-shared/scripts/testing.mjs";
import { BRANCH } from "./tdd-fixture.mjs";

export const CLI = fileURLToPath(new URL("../tdd-cli.mjs", import.meta.url));
// The cycle limit's note goes through gh, so no command here may reach
// GitHub: gh finds no login and an unreachable host, and the note fails.
const GH_HOME = mkdtempSync(join(tmpdir(), "tdd-gh-"));
after(() => rmSync(GH_HOME, { recursive: true, force: true }));
const TOKENS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
];
const OFFLINE = Object.fromEntries(
  Object.entries({
    ...process.env,
    GH_CONFIG_DIR: GH_HOME,
    GH_HOST: "github.invalid",
  }).filter(([key]) => !TOKENS.includes(key.toUpperCase())),
);

export const cli = (args, cwd) => {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: OFFLINE,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

// A checkout whose branch is on a bare origin, and a state folder, at the
// turn `current` describes.
export function build(t, current) {
  const origin = scratch(t, "tdd-origin-");
  git(origin, ["init", "-q", "--bare"]);
  const repo = initRepo(t, "tdd-check-");
  writeFileSync(join(repo, "README.md"), "boxes\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", BRANCH]);
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "-u", "origin", BRANCH]);
  const dir = scratch(t, "tdd-state-");
  mkdirSync(join(dir, "turns"));
  writeFileSync(join(dir, "state.json"), JSON.stringify(current));
  return { repo, dir };
}

export const said = (outcome, extra = {}) =>
  JSON.stringify({ outcome, summary: `${outcome} said`, ...extra });

// Runs the check node's command on a turn's output, which it writes to the
// state folder first and passes by path.
export function check({ repo, dir }, result) {
  const file = join(dir, "attempt.json");
  writeFileSync(file, result);
  return cli(
    [
      "check",
      `--dir=${dir}`,
      `--repo=${repo}`,
      "--repository=TychoHenzen/write-off",
      `--result=${file}`,
    ],
    repo,
  );
}

export const saved = (dir) =>
  JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
