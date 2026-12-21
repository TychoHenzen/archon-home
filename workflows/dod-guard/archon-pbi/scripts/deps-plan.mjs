// Which npm command, if any, deps.mjs runs in a checkout.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { installedFrom } from "./deps-state.mjs";

// `npm ci` installs from these, from the first one that is there.
const NPM_LOCKS = ["npm-shrinkwrap.json", "package-lock.json"];
// Another package manager's lockfile: that project is not installed here.
const OTHER_LOCKS = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const QUIET = ["--no-audit", "--no-fund"];

const has = (repo, ...path) => existsSync(join(repo, ...path));
const found = (repo, names) => names.find((name) => has(repo, name));

// What to run where npm's own lockfile is `lock`: `npm ci`, unless
// node_modules was installed from it.
function lockedPlan(repo, lock) {
  const lockText = readFileSync(join(repo, lock), "utf8");
  if (installedFrom(repo, lockText)) {
    return { skip: `node_modules is already installed from ${lock}` };
  }
  return { args: ["ci", ...QUIET], lockText };
}

// What to run in the checkout: { skip } with the reason, or { args }, the
// arguments of the one npm command, and { lockText }, the lockfile it installs
// from. `npm install` runs only where there is no lockfile and no
// node_modules, and then writes no lockfile, so it changes no tracked file.
export function installPlan(repo) {
  if (!has(repo, "package.json")) {
    return { skip: "no package.json at the root, so not an npm project" };
  }
  const lock = found(repo, NPM_LOCKS);
  if (lock) return lockedPlan(repo, lock);
  if (has(repo, "node_modules", ".package-lock.json")) {
    return { skip: "node_modules is already installed, with no npm lockfile" };
  }
  const other = found(repo, OTHER_LOCKS);
  if (other) return { skip: `${other} names a package manager other than npm` };
  return { args: ["install", "--no-package-lock", ...QUIET] };
}
