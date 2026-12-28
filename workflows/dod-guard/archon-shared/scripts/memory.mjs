// A queue's pick starts a few hundred processes in a row, and the steps after it start agent sessions.
// None of them can start once the machine has no memory left to promise a new process, so a pick first
// asks how much is left, and when too little is, it skips this tick instead of failing, as it does for
// a low GitHub API budget (gh-budget.mjs). The next tick asks again.
//
// What counts is the commit headroom: RAM and page file together, less what running processes already
// hold. Full RAM alone is no reason to skip, by the owner's decision of 2026-12-11. The first gate
// measured available RAM, and on 2026-12-10 it skipped three CardCleaner ticks at 630 to 771 MB of
// available RAM while the page file still had room.
import { execFileSync } from "node:child_process";
import { freemem } from "node:os";

const MB = 1024 * 1024;

// ASSUMPTION: under 1024 MB of commit headroom a new process is about to be refused its memory.
// Nobody has measured a pick that close to the limit. On 2026-12-11 this laptop had 19312 MB of
// headroom with 2499 MB of RAM available, so a reserve this low skips a tick only when the page file
// is nearly full as well. pick writes what it measured to memory.json, so the folders of runs that
// still fail say what the reserve should be.
export const RESERVE_MB = 1024;

// Every reason low memory gives starts this way, so daily-review can count the ticks it cost.
export const LOW_MEMORY = "This machine is low on memory";

// The RAM a new process can use without paging, in whole megabytes. On Windows os.freemem() is the
// available memory, which counts the standby cache as well as the free pages. It decides nothing:
// memory.json records it beside the headroom.
export function availableMb(read = freemem) {
  return Math.floor(read() / MB);
}

// Windows keeps the commit headroom in Win32_OperatingSystem.FreeVirtualMemory, in kilobytes, and Node
// has no call that reads it. `exec` is the tests' seam. No test starts a live
// PowerShell, since a late answer fails the run at random (#142).
export function askWindows(exec = execFileSync, timeout = 30_000) {
  return exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory"],
    { encoding: "utf8", timeout, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  );
}

// The commit headroom in whole megabytes, or null when the machine does not say. `ask` returns the
// kilobytes Windows prints.
// ASSUMPTION: the queues run on Windows alone, so any other system answers with its available RAM,
// which is the nearest figure Node has there.
export function headroomMb({ system = process.platform, ask = askWindows, read = freemem, timeout } = {}) {
  if (system !== "win32") {
    return availableMb(read);
  }
  let printed;
  try {
    printed = String(ask(undefined, timeout)).trim();
  } catch (error) {
    if (error?.code === "ETIMEDOUT") throw error;
    return null;
  }
  return /^\d+$/u.test(printed) ? Math.floor(Number(printed) / 1024) : null;
}

// Why the machine has too little memory to start a pick, or "" when it has enough. A machine that did
// not say how much it has left (null) has enough: an unanswered question is no reason to skip a tick.
export function memoryShortfall(headroom, reserve = RESERVE_MB) {
  if (headroom === null || headroom >= reserve) {
    return "";
  }
  return `${LOW_MEMORY} (${headroom} MB left of RAM and page file together, below the ${reserve} MB a queue keeps free), so this tick waits for the next`;
}
