// What the deps.mjs tests share: a committed repository as a new worktree
// would find it, an npm that installs one package and records its call, and
// for the real npm, lockfiles that pin one version or another of a package
// packed in a temporary folder, so no test reaches a registry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import {
  commitAll,
  git,
  initRepo,
  scratch,
} from "../../../archon-shared/scripts/testing.mjs";

export const NPM = { "package.json": "{}\n", "package-lock.json": "{}\n" };
export const IGNORED = { ".gitignore": "node_modules/\n" };

// A committed repository holding `files`.
export function repoWith(t, files) {
  const repo = initRepo(t, "deps-");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  commitAll(repo);
  return repo;
}

// An npm that puts one package in node_modules, as the real one would, then
// runs `extra(repo)`. Each call's arguments go to `calls`.
export function fakeNpm(calls, extra = () => {}) {
  return (repo, args) => {
    calls.push(args);
    const modules = join(repo, "node_modules");
    mkdirSync(join(modules, "pkg"), { recursive: true });
    writeFileSync(join(modules, ".package-lock.json"), "{}\n");
    writeFileSync(join(modules, "pkg", "index.js"), "module.exports = 1;\n");
    extra(repo);
    return { status: 0, error: "" };
  };
}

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

// Writes a package.json that depends on version `version` of "dep", with the
// lockfile npm makes for it, and leaves both uncommitted. What `pins` names
// beside `dep` goes into the package.json.
export function pinDep(t, repo, { dep: version, ...extra }) {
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
