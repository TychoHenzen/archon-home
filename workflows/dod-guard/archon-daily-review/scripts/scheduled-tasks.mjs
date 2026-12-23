// The Windows scheduled tasks that fire Archon's trigger bindings. Archon's
// own timer is a Task Scheduler task named Archon-<binding id>, so a binding
// whose task is disabled starts no run, and only Task Scheduler says so.
import { spawnSync } from "node:child_process";
import process from "node:process";

export const taskNameOf = (bindingId) => `Archon-${bindingId}`;

// State is an enum, which ConvertTo-Json writes as a number unless it is text.
const LIST_TASKS = [
  "Get-ScheduledTask -TaskName 'Archon-*'",
  "ForEach-Object { [pscustomobject]@{ name = $_.TaskName; state = $_.State.ToString() } }",
  "ConvertTo-Json -Compress",
].join(" | ");

// The Archon tasks on this machine, as { name, enabled }, or null when they
// cannot be read: off Windows there is no Task Scheduler, and a failed
// PowerShell call says nothing about the tasks. `spawn` is the seam tests use.
export function readTasks({ spawn = spawnSync, platform = process.platform } = {}) {
  if (platform !== "win32") return null;
  const reply = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", LIST_TASKS], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  if (reply.status !== 0) return null;
  const text = String(reply.stdout ?? "").trim();
  if (text === "") return [];
  try {
    const parsed = JSON.parse(text);
    // ConvertTo-Json writes one task as an object and several as an array.
    return [parsed].flat().map(({ name, state }) => ({ name, enabled: state !== "Disabled" }));
  } catch {
    return null;
  }
}
