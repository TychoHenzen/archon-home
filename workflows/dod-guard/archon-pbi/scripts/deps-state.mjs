// Whether node_modules was installed from the lockfile the checkout holds now,
// which is what tells deps.mjs to leave it or to install again.
//
// deps.mjs stamps node_modules with the lockfile it installed from and with
// the tree npm recorded there (node_modules/.package-lock.json). While that
// tree is unchanged, the stamp answers. A tree that someone else installed,
// such as a session that ran `npm install` to add a package, is compared with
// the lockfile package by package.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TREE = ["node_modules", ".package-lock.json"];
const STAMP = ["node_modules", ".pbi-lockfile.json"];

const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const hash = (text) => createHash("sha256").update(text ?? "").digest("hex");

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The packages a lockfile pins, without the root project's own entry, or null
// where they cannot be read: an npm 6 lockfile lists them in another shape.
function packagesOf(text) {
  const lock = parsed(text);
  if (!lock || (!lock.packages && lock.dependencies)) return null;
  const { "": _root, ...packages } = lock.packages ?? {};
  return packages;
}

// The same for two lockfiles that pin the same packages, so a change to the
// project's own version installs nothing.
function fingerprint(lockText) {
  const packages = packagesOf(lockText);
  return hash(packages ? JSON.stringify(packages) : lockText);
}

const sameWherePinned = (a, b) => !a || !b || a === b;

const samePackage = (locked, installed) =>
  locked.version === installed.version &&
  Boolean(locked.link) === Boolean(installed.link) &&
  sameWherePinned(locked.resolved, installed.resolved) &&
  sameWherePinned(locked.integrity, installed.integrity);

// ASSUMPTION: a locked package that the tree lacks was skipped by npm, not
// left out by an older install, when it is optional, as a package built for
// another platform is. A linked package says so on the entry it points to.
function mayBeAbsent(packages, entry) {
  const target = entry.link ? (packages[entry.resolved] ?? entry) : entry;
  return Boolean(target.optional || target.devOptional);
}

// Whether the tree holds every locked package and no other.
function sameTree(installed, locked) {
  if (Object.keys(installed).some((name) => !locked[name])) return false;
  return Object.entries(locked).every(([name, entry]) =>
    installed[name]
      ? samePackage(entry, installed[name])
      : mayBeAbsent(locked, entry),
  );
}

function treeHolds(tree, locked) {
  const installed = tree === null ? null : packagesOf(tree);
  return Boolean(installed && locked) && sameTree(installed, locked);
}

export function installedFrom(repo, lockText) {
  const tree = read(join(repo, ...TREE));
  const stamp = parsed(read(join(repo, ...STAMP)) ?? "null");
  if (stamp && stamp.tree === hash(tree)) {
    return stamp.lock === fingerprint(lockText);
  }
  return treeHolds(tree, packagesOf(lockText));
}

// Records what the install that just ran was made from. A project that pins
// no package gets no node_modules from npm, so this makes one to hold it.
export function stampInstall(repo, lockText) {
  const stamp = {
    lock: fingerprint(lockText),
    tree: hash(read(join(repo, ...TREE))),
  };
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  writeFileSync(join(repo, ...STAMP), `${JSON.stringify(stamp)}\n`);
}
