// #227: a lock that a running process holds is never removed, and a lock
// that is only moments old is waited for before it counts as leftover.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { git, scratch } from "../../archon-shared/scripts/testing.mjs";
import { clearLeftoverLock } from "./index-lock.mjs";
import { leaveLock, lockPath } from "./testing/lock.mjs";
import { issueBranch } from "./testing/origin.mjs";

const BRANCH = "codex/3-fix-the-queue";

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
  const [command, args] =
    process.platform === "win32" ? ["powershell", ["-NoProfile", "-Command", windows]] : ["node", ["-e", posix]];
  return spawn(command, args, { stdio: "ignore", windowsHide: true });
}

test("Keeps: a lock that a running process holds is never removed", async (t) => {
  const { repo, checkout } = issueBranch(t, BRANCH);
  git(repo, ["switch", "-q", "--detach"]);
  const flags = scratch(t, "lock-flags-");
  const [held, release] = ["held", "release"].map((name) => join(flags, name));
  const lock = lockPath(repo);
  const child = holder(lock, held, release);
  const ended = new Promise((resolve) => child.on("close", resolve));
  try {
    // A loaded machine can take minutes to start the holder, so this waits for
    // it to take the lock or to end, and for no fixed time.
    while (!existsSync(held) && child.exitCode === null) {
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
