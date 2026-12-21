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

// What a git call in the open stretch is told so that a transfer that stalls
// ends by itself: git gives up on an HTTP(S) transfer that moves less than 1
// byte a second for a third of the time left, well before the call's timeout.
// A call killed at its timeout leaves its helpers behind on Windows, so the
// timeout is only the backstop, for what this does not reach, such as ssh.
// These are environment variables, so every git the call starts inherits them.
// Outside every stretch there is nothing to add.
export function stallLimits() {
  const left = timeLeft();
  if (left === undefined) {
    return {};
  }
  return {
    GIT_HTTP_LOW_SPEED_LIMIT: "1",
    GIT_HTTP_LOW_SPEED_TIME: String(Math.max(1, Math.floor(left / 3000))),
  };
}

// How long ending a timed-out call's helpers may take. It takes PowerShell, and
// the sweep of dead runs waits for it past its budget, so this stays short. The
// stalled-push test raises it, since on a loaded machine PowerShell took 2
// minutes to start.
export const reapLimit = { ms: 15_000 };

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
  const options = { windowsHide: true, timeout: reapLimit.ms };
  spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], options);
}
