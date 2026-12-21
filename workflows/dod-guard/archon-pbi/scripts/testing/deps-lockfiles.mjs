// What the deps.mjs tests with the real npm share: lockfiles that pin one
// version or another of a package packed in a temporary folder, so that npm
// runs offline and no test reaches a registry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../../archon-shared/scripts/testing.mjs";

// Makes the npm of this process, and of every process it starts, work offline.
export function offline(t) {
  const saved = process.env.npm_config_offline;
  process.env.npm_config_offline = "true";
  t.after(() => {
    if (saved === undefined) delete process.env.npm_config_offline;
    else process.env.npm_config_offline = saved;
  });
}

// Runs `npm <words>` in `cwd`, and gives back the spawn result.
export const npm = (cwd, words) =>
  spawnSync(`npm ${words} --no-audit --no-fund`, {
    cwd,
    shell: true,
    encoding: "utf8",
  });

// Packs version `version` of package `name` into `folder` and returns the
// file's name.
export function pack(t, folder, { name = "dep", version, ...rest }) {
  const from = scratch(t, "deps-pack-");
  const manifest = { name, version, ...rest };
  writeFileSync(join(from, "package.json"), JSON.stringify(manifest));
  mkdirSync(folder, { recursive: true });
  const at = folder.replaceAll("\\", "/");
  const made = npm(from, `pack --pack-destination "${at}"`);
  assert.equal(made.status, 0, made.stderr);
  return `${name}-${version}.tgz`;
}

function writePinned(t, repo, { dep: version, ...extra }) {
  const file = pack(t, join(repo, "vendor"), { version });
  const manifest = {
    name: "app",
    version: "1.0.0",
    private: true,
    dependencies: { dep: `file:vendor/${file}` },
    ...extra,
  };
  writeFileSync(join(repo, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  const made = npm(repo, "install --package-lock-only");
  assert.equal(made.status, 0, made.stderr);
}

// npm takes seconds to pack and to lock, so each plain pin is made once in a
// test file's process and written again from here.
const made = new Map();

function filesOf(repo, version) {
  const names = ["package.json", "package-lock.json", ".gitignore", `vendor/dep-${version}.tgz`];
  return names.map((name) => [name, readFileSync(join(repo, name))]);
}

// Writes a package.json that depends on version `dep` of "dep", with the
// lockfile npm makes for it, and leaves both uncommitted. What `pins` names
// beside `dep` goes into the package.json.
export function pinDep(t, repo, pins) {
  const plain = Object.keys(pins).length === 1;
  if (!plain || !made.has(pins.dep)) {
    writePinned(t, repo, pins);
    if (plain) made.set(pins.dep, filesOf(repo, pins.dep));
    return;
  }
  mkdirSync(join(repo, "vendor"), { recursive: true });
  for (const [name, bytes] of made.get(pins.dep)) writeFileSync(join(repo, name), bytes);
}

// The version of "dep" that node_modules holds.
export const installedVersion = (repo) =>
  JSON.parse(readFileSync(join(repo, "node_modules", "dep", "package.json")))
    .version;

// A repository whose main pins dep 1.0.0 and whose branch `next` pins 2.0.0,
// checked out on main with no node_modules.
export function twoLocks(t) {
  offline(t);
  const repo = initRepo(t, "deps-lock-");
  pinDep(t, repo, { dep: "1.0.0" });
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "next"]);
  pinDep(t, repo, { dep: "2.0.0" });
  commitAll(repo);
  git(repo, ["switch", "-q", "-"]);
  return repo;
}
