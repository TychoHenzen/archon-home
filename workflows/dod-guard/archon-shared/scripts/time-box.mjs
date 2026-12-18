import { spawnSync } from "node:child_process";
import process from "node:process";

// The time a stretch of synchronous git work may take (#214), since a push
// that stalls never returns by itself. Each call inside `within` gets what is
// left of the stretch as its timeout.

// ASSUMPTION: the work inside `within` is synchronous, so one stretch is open
// at a time and a module level end time is never read by other work.
let endsAt = Infinity;

// Runs `work`, with the git calls it makes limited to `ms` milliseconds in all.
export function within(ms, work) {
  const before = endsAt;
  endsAt = Date.now() + ms;
  try {
    return work();
  } finally {
    endsAt = before;
  }
}

// The timeout for the next call: what is left of the open stretch, at least 1
// millisecond, or undefined, which means no limit, outside every stretch.
export const timeLeft = () => (endsAt === Infinity ? undefined : Math.max(1, endsAt - Date.now()));

// A call that timed out is killed, but on Windows the helper it started stays
// alive and holds the call's folder: killing `git push` leaves git-remote-http
// waiting on the stalled connection, and Archon cannot remove a worktree that a
// process is still in. So the helpers of a call that timed out are ended too.
// The parent's process id is still the helpers' parent id after it is gone.
export function reapHelpers(result) {
  if (result.error?.code !== "ETIMEDOUT" || !result.pid || process.platform !== "win32") {
    return;
  }
  const children = `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${result.pid}'`;
  const script = `${children} | ForEach-Object { taskkill /T /F /PID $_.ProcessId | Out-Null }`;
  const options = { windowsHide: true, timeout: 15_000 };
  spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], options);
}
