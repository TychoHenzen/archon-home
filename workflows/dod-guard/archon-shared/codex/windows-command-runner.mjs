import { readFileSync } from "node:fs";

// Keep the native script in its own language; preserve template-literal LF semantics.
export const WINDOWS_RUNNER = readFileSync(new URL("./windows-command-runner.ps1", import.meta.url), "utf8")
  .replace(/\r\n/gu, "\n");

export function quoteWindowsArg(value) {
  const text = String(value);
  let quoted = '"';
  let slashes = 0;
  for (const character of text) {
    if (character === "\\") {
      slashes += 1;
      continue;
    }
    if (character === '"') {
      quoted += `${"\\".repeat(slashes * 2 + 1)}"`;
      slashes = 0;
      continue;
    }
    quoted += `${"\\".repeat(slashes)}${character}`;
    slashes = 0;
  }
  return `${quoted}${"\\".repeat(slashes * 2)}"`;
}

export function runWindowsCommand(
  command,
  { cwd, limitMs, limitMb, nativeProgram, nativeArgs },
  runner,
) {
  const nativeLine = nativeProgram
    ? [nativeProgram, ...(nativeArgs ?? [])].map(quoteWindowsArg).join(" ")
    : "";
  return runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_RUNNER], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: limitMs,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      ARCHON_COMMAND: command,
      ARCHON_COMMAND_CWD: cwd,
      ARCHON_COMMAND_MEMORY_MB: String(limitMb),
      ARCHON_COMMAND_MODE: nativeProgram ? "native" : "shell",
      ARCHON_COMMAND_PROGRAM: nativeProgram ?? "",
      ARCHON_COMMAND_LINE: nativeLine,
    },
  });
}
