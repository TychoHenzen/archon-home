// Whether a running process has a file open, for index-lock.mjs: a lock file
// that a live git process holds is never removed (#227). Where a platform
// cannot say, the file counts as held, so nothing is removed on a guess.
import { spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import process from "node:process";

// Only a process's own user and root may list its open files.
const HIDDEN = new Set(["EACCES", "EPERM"]);

// The comm file is readable by everyone, and names the program.
function isGit(fs, pid) {
  try {
    return /^git(?:-|$)/u.test(fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim());
  } catch {
    return false;
  }
}

// A descriptor closed since the folder was listed names no file.
function linkOf(fs, path) {
  try {
    return fs.readlinkSync(path);
  } catch (error) {
    if (error.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

// A git process whose open files are hidden counts as holding the file.
function opens(fs, pid, target) {
  const dir = `/proc/${pid}/fd`;
  try {
    return fs.readdirSync(dir).some((fd) => linkOf(fs, `${dir}/${fd}`) === target);
  } catch (error) {
    return HIDDEN.has(error.code) && isGit(fs, pid);
  }
}

// Linux lists every open file of a process under /proc/<pid>/fd. A file that
// is gone by now was its holder's, which just finished, so nothing is removed.
// `fs` is the tests' seam, since only Linux has /proc.
export function procHolds(file, fs = nodeFs) {
  let target;
  try {
    target = fs.realpathSync(file);
  } catch {
    return true;
  }
  const pids = fs.readdirSync("/proc").filter((name) => /^\d+$/u.test(name));
  return pids.some((pid) => opens(fs, pid, target));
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
