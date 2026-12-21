// What the deps.mjs tests with a stand-in for npm share: a committed
// repository as a new worktree would find it, and an npm that installs one
// package and records its call. deps-lockfiles.mjs has the real npm's part.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  commitAll,
  initRepo,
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
