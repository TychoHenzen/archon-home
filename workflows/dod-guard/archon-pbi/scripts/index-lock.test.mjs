// #227: a killed git process left an empty index.lock in the run's checkout,
// and the switch that starts a stage failed on it until someone deleted the
// file by hand. Both switches that start a stage remove an empty lock that no
// running git process holds, and name it in their note.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { branchFor } from "./build-start.mjs";
import { clearLeftoverLock } from "./index-lock.mjs";
import { issueBranch, onGitHub } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";

// Leaves the lock a killed git process would: an empty index.lock in the
// checkout's git folder. Returns its path.
// It is a minute old unless `age` says otherwise, because a lock that a live
// git process holds is young (index-lock.mjs waits for those).
function leaveLock(repo, content = "", age = 60_000) {
  const lock = join(git(repo, ["rev-parse", "--absolute-git-dir"]), "index.lock");
  writeFileSync(lock, content);
  const when = new Date(Date.now() - age);
  utimesSync(lock, when, when);
  return lock;
}

test("E1: the switch onto a pull request's branch removes an empty leftover lock", (t) => {
  const { repo, origin, moveOnGitHub, switched } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const remote = moveOnGitHub();
  const lock = leaveLock(repo);
  const out = switched();
  assert.equal(out.head, remote);
  assert.equal(git(repo, ["branch", "--show-current"]), BRANCH);
  assert.equal(onGitHub(origin, BRANCH), remote);
  assert.equal(existsSync(lock), false);
  assert.ok(out.note.includes(`Removed the empty leftover lock file ${lock}`), out.note);
});

test("E2: a build's start removes an empty leftover lock and switches to the new branch", (t) => {
  const { repo, base } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  const lock = leaveLock(repo);
  const taken = branchFor(repo, { repository: "o/r", number: 9, title: "Fix a thing", keep: false, base });
  assert.equal(taken.branch, "codex/9-fix-a-thing");
  assert.equal(git(repo, ["branch", "--show-current"]), taken.branch);
  assert.equal(existsSync(lock), false);
  assert.ok(taken.note.includes(`Removed the empty leftover lock file ${lock}`), taken.note);
});

test("Keeps: a build's start in a checkout with no lock has no lock note", (t) => {
  const { repo, base } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", base]);
  const taken = branchFor(repo, { repository: "o/r", number: 9, title: "Fix a thing", keep: false, base });
  assert.equal(taken.note, "");
});

test("Keeps: a lock with content stays and stops the switch", (t) => {
  const { repo, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const lock = leaveLock(repo, "half a write\n");
  assert.equal(clearLeftoverLock(repo), "");
  const result = checkout();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("index.lock"), result.stderr);
  assert.equal(statSync(lock).size, 13);
});

test("Keeps: a lock for a ref rather than the index stays", (t) => {
  const { repo } = issueBranch(t, BRANCH);
  const ref = join(git(repo, ["rev-parse", "--absolute-git-dir"]), "refs", "heads", `${BRANCH}.lock`);
  writeFileSync(ref, "");
  assert.equal(clearLeftoverLock(repo), "");
  assert.equal(existsSync(ref), true);
});

// A process that has created the lock and not yet closed it, as git does
// while it works on the index. Windows git opens the file without the right
// to delete it, so the stand-in does the same there.
function holder(lock, held, release) {
  const posix = [
    'const fs = require("node:fs");',
    `const fd = fs.openSync(${JSON.stringify(lock)}, "wx");`,
    `fs.writeFileSync(${JSON.stringify(held)}, "");`,
    `const wait = () => (fs.existsSync(${JSON.stringify(release)}) ? process.exit(0) : setTimeout(wait, 100));`,
    "wait(); void fd;",
  ].join("\n");
  const windows = [
    `$f = [IO.File]::Open('${lock}', 'CreateNew', 'ReadWrite', 'ReadWrite')`,
    `New-Item -ItemType File '${held}' | Out-Null`,
    `while (-not (Test-Path '${release}')) { Start-Sleep -Milliseconds 100 }`,
    "$f.Close()",
  ].join("\n");
  const args = process.platform === "win32" ? ["powershell", ["-NoProfile", "-Command", windows]] : ["node", ["-e", posix]];
  return spawn(args[0], args[1], { stdio: "ignore", windowsHide: true });
}

test("Keeps: a lock that a running process holds is never removed", async (t) => {
  const { repo, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const flags = scratch(t, "lock-flags-");
  const [held, release] = ["held", "release"].map((name) => join(flags, name));
  const lock = join(git(repo, ["rev-parse", "--absolute-git-dir"]), "index.lock");
  const child = holder(lock, held, release);
  const ended = new Promise((resolve) => child.on("close", resolve));
  try {
    for (let wait = 0; !existsSync(held) && wait < 300; wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(existsSync(held), "the holder never took the lock");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    assert.equal(clearLeftoverLock(repo), "");
    assert.notEqual(checkout().status, 0);
    assert.equal(existsSync(lock), true, "the held lock was removed");
  } finally {
    writeFileSync(release, "");
    await ended;
  }
});

test("a lock younger than the grace is waited for before it counts as leftover", (t) => {
  const { repo } = issueBranch(t, BRANCH);
  const lock = leaveLock(repo, "", 0);
  const started = Date.now();
  const note = clearLeftoverLock(repo, { grace: 600 });
  assert.ok(Date.now() - started >= 300, "the lock was removed at once");
  assert.ok(note.includes(lock), note);
  assert.equal(existsSync(lock), false);
});
