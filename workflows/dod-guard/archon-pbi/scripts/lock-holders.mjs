// Whether a running process has a file open, for index-lock.mjs: a lock file
// that a live git process holds is never removed (#227). Where a platform
// cannot say, the file counts as held, so nothing is removed on a guess.
import { spawnSync } from "node:child_process";
import { readdirSync, readlinkSync, realpathSync } from "node:fs";
import process from "node:process";

// Linux lists every open file of a process under /proc/<pid>/fd.
function procHolds(file) {
  const target = realpathSync(file);
  const opens = (pid) => {
    try {
      const dir = `/proc/${pid}/fd`;
      return readdirSync(dir).some((fd) => readlinkSync(`${dir}/${fd}`) === target);
    } catch {
      return false;
    }
  };
  return readdirSync("/proc").filter((name) => /^\d+$/u.test(name)).some(opens);
}

function lsofHolds(file) {
  const result = spawnSync("lsof", ["-t", "--", file], { encoding: "utf8", windowsHide: true });
  return result.error ? true : result.stdout.trim() !== "";
}

// Windows opens a file git holds without the right to delete it, so the
// removal itself fails there (index-lock.mjs reads that as held).
const CHECKS = { linux: procHolds, darwin: lsofHolds, win32: () => false };

export function isHeld(file) {
  return (CHECKS[process.platform] ?? (() => true))(file);
}
