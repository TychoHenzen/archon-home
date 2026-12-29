import { spawnSync } from "node:child_process";
import { RESERVE_MB, headroomMb } from "../scripts/memory.mjs";

const MB = 1024 * 1024;
const DEFAULT_LIMIT_MS = 10 * 60 * 1000;

const WINDOWS_RUNNER = String.raw`
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class ArchonCommand {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize;
    public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;
    public int dwFlags; public short wShowWindow; public short cbReserved2;
    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }
  [StructLayout(LayoutKind.Sequential)]
  public struct BASIC_LIMIT {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public int LimitFlags;
    public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public int ActiveProcessLimit;
    public UIntPtr Affinity; public int PriorityClass; public int SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
  [StructLayout(LayoutKind.Sequential)]
  public struct EXTENDED_LIMIT {
    public BASIC_LIMIT BasicLimitInformation; public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct COMPLETION_PORT { public IntPtr CompletionKey; public IntPtr CompletionPort; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref EXTENDED_LIMIT info, uint length);
  [DllImport("kernel32.dll", EntryPoint="SetInformationJobObject", SetLastError=true)]
  static extern bool SetJobCompletionPort(IntPtr job, int infoClass, ref COMPLETION_PORT info, uint length);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CreateProcess(string app, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string cwd, ref STARTUPINFO startup, out PROCESS_INFORMATION info);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool QueryInformationJobObject(IntPtr job, int infoClass, ref EXTENDED_LIMIT info, uint length, out uint returned);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr existing, UIntPtr key, uint threads);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetQueuedCompletionStatus(IntPtr port, out uint message, out UIntPtr key, out IntPtr overlapped, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateMutex(IntPtr attributes, bool owner, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReleaseMutex(IntPtr mutex);
  static void Check(bool success, string action) { if (!success) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), action); }
  static IntPtr Job(string name, ulong bytes, bool shared) {
    IntPtr mutex = shared ? CreateMutex(IntPtr.Zero, false, @"Local\Archon.CommandGuard.Mutex") : IntPtr.Zero;
    if (shared) Check(mutex != IntPtr.Zero, "CreateMutex");
    if (shared) WaitForSingleObject(mutex, 0xffffffff);
    try {
      IntPtr job = CreateJobObject(IntPtr.Zero, name); Check(job != IntPtr.Zero, "CreateJobObject");
      var limits = new EXTENDED_LIMIT();
      uint returned;
      bool existing = shared && Marshal.GetLastWin32Error() == 183;
      if (existing) {
        Check(QueryInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(EXTENDED_LIMIT)), out returned), "QueryInformationJobObject");
        ulong current = limits.JobMemoryLimit.ToUInt64();
        if (current != 0 && current <= bytes) return job;
      }
      limits.BasicLimitInformation.LimitFlags = 0x2000 | 0x200;
      limits.JobMemoryLimit = (UIntPtr)bytes;
      Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(EXTENDED_LIMIT))), "SetInformationJobObject");
      return job;
    } finally {
      if (shared) { ReleaseMutex(mutex); CloseHandle(mutex); }
    }
  }
  public static int Run(string command, string cwd, ulong bytes) {
    string shell = Environment.GetEnvironmentVariable("ARCHON_GUARD_SHELL") ?? "powershell.exe";
    string script = "Invoke-Expression ([Environment]::GetEnvironmentVariable('ARCHON_COMMAND')); $commandSucceeded = $?; $commandExitCode = $LASTEXITCODE; if ($commandExitCode -ne $null -and $commandExitCode -ne 0) { exit $commandExitCode }; if (-not $commandSucceeded) { exit 1 }";
    return RunProcess(shell, new StringBuilder("\"" + shell + "\" -NoLogo -NoProfile -NonInteractive -Command \"" + script + "\""), cwd, bytes);
  }
  public static int RunNative(string program, string line, string cwd, ulong bytes) {
    return RunProcess(program, new StringBuilder(line), cwd, bytes);
  }
  static int RunProcess(string program, StringBuilder line, string cwd, ulong bytes) {
    IntPtr shared = Job(@"Local\Archon.CommandGuard", bytes, true);
    IntPtr own = Job(null, bytes, false);
    IntPtr port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
    Check(port != IntPtr.Zero, "CreateIoCompletionPort");
    var association = new COMPLETION_PORT { CompletionKey = IntPtr.Zero, CompletionPort = port };
    Check(SetJobCompletionPort(own, 7, ref association, (uint)Marshal.SizeOf(typeof(COMPLETION_PORT))), "AssociateCompletionPort");
    var startup = new STARTUPINFO(); startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    var info = new PROCESS_INFORMATION();
    Check(CreateProcess(null, line, IntPtr.Zero, IntPtr.Zero, true, 0x4, IntPtr.Zero, cwd, ref startup, out info), "CreateProcess");
    try {
      Check(AssignProcessToJobObject(shared, info.hProcess), "AssignProcessToJobObject(shared)");
      Check(AssignProcessToJobObject(own, info.hProcess), "AssignProcessToJobObject(command)");
      Check(ResumeThread(info.hThread) != 0xffffffff, "ResumeThread");
      bool memoryLimitReached = false;
      while (WaitForSingleObject(info.hProcess, 50) == 0x102) {
        uint message; UIntPtr key; IntPtr overlapped;
        if (GetQueuedCompletionStatus(port, out message, out key, out overlapped, 0) && (message == 9 || message == 10)) {
          memoryLimitReached = true;
          TerminateJobObject(own, 0xC0000017);
        }
      }
      uint code; Check(GetExitCodeProcess(info.hProcess, out code), "GetExitCodeProcess");
      return memoryLimitReached ? unchecked((int)0xC0000017) : unchecked((int)code);
    } finally { CloseHandle(info.hThread); CloseHandle(info.hProcess); CloseHandle(port); CloseHandle(own); CloseHandle(shared); }
  }
}
'@
Add-Type -TypeDefinition $source
$bytes = [UInt64]([UInt64]$env:ARCHON_COMMAND_MEMORY_MB * 1MB)
$env:ARCHON_GUARD_SHELL = Join-Path $PSHOME 'powershell.exe'
try {
  if ($env:ARCHON_COMMAND_MODE -eq 'native') {
    $status = [ArchonCommand]::RunNative($env:ARCHON_COMMAND_PROGRAM, $env:ARCHON_COMMAND_LINE, $env:ARCHON_COMMAND_CWD, $bytes)
  } else {
    $status = [ArchonCommand]::Run($env:ARCHON_COMMAND, $env:ARCHON_COMMAND_CWD, $bytes)
  }
  exit $status
} catch {
  [Console]::Error.WriteLine($_.Exception.ToString())
  exit 125
}
`;

export function effectiveMemoryLimitMb({ requestedMb, headroom = headroomMb() } = {}) {
  if (Number.isFinite(requestedMb) && requestedMb > 0) return Math.floor(requestedMb);
  if (headroom === null) return null;
  return Math.max(0, Math.floor(headroom - RESERVE_MB));
}

function stepName() {
  const direct = process.env.ARCHON_STEP_NAME ?? process.env.ARCHON_NODE_NAME ?? process.env.ARCHON_NODE_ID;
  if (direct) return direct;
  try {
    const execution = JSON.parse(process.env.ARCHON_NODE_EXECUTION ?? "{}");
    const fromExecution = execution.nodeName ?? execution.node_name ?? execution.nodeId ?? execution.node_id;
    if (fromExecution) return fromExecution;
  } catch {
    // A missing or malformed execution label does not stop guarded commands.
  }
  return process.env.WORKFLOW_ID ? `active node in workflow run ${process.env.WORKFLOW_ID}` : "active workflow node";
}

export function runGuardedCommand(command, {
  cwd = process.cwd(),
  limitMs = DEFAULT_LIMIT_MS,
  memoryLimitMb,
  step = stepName(),
  runner = spawnSync,
  nativeProgram,
  nativeArgs,
} = {}) {
  if (typeof command !== "string" || !command.trim()) throw new Error("A shell command is required");
  if (!Number.isFinite(limitMs) || limitMs <= 0) throw new Error("The command time limit must be above 0");
  const limitMb = effectiveMemoryLimitMb({ requestedMb: memoryLimitMb });
  if (process.platform === "win32" && (limitMb === null || limitMb < 1)) {
    throw new Error("Cannot start the command because the host commit reserve leaves no command memory");
  }
  if (process.platform !== "win32") {
    const result = runner(command, { cwd, shell: true, encoding: "utf8", timeout: limitMs, maxBuffer: 64 * MB });
    return {
      status: result.status,
      timedOut: result.error?.code === "ETIMEDOUT",
      memoryLimited: result.status === -1073741801 || result.status === 3221225495,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      error: result.error?.message ?? "",
      step,
      command,
      limitMs,
      memoryLimitMb: limitMb,
    };
  }
  const result = runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_RUNNER], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: limitMs,
    maxBuffer: 64 * MB,
    env: {
      ...process.env,
      ARCHON_COMMAND: command,
      ARCHON_COMMAND_CWD: cwd,
      ARCHON_COMMAND_MEMORY_MB: String(limitMb),
      ARCHON_COMMAND_MODE: nativeProgram ? "native" : "shell",
      ARCHON_COMMAND_PROGRAM: nativeProgram ?? "",
      ARCHON_COMMAND_LINE: nativeProgram
        ? [nativeProgram, ...(nativeArgs ?? [])].map(quoteWindowsArg).join(" ")
        : "",
    },
  });
  const timedOut = result.error?.code === "ETIMEDOUT";
  return {
    status: result.status,
    timedOut,
    memoryLimited: result.status === -1073741801 || result.status === 3221225495,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: timedOut ? "" : result.error?.message ?? "",
    step,
    command,
    limitMs,
    memoryLimitMb: limitMb,
  };
}

export { DEFAULT_LIMIT_MS };

function quoteWindowsArg(value) {
  const text = String(value);
  let quoted = '"';
  let slashes = 0;
  for (const character of text) {
    if (character === "\\") {
      slashes += 1;
    } else if (character === '"') {
      quoted += `${"\\".repeat(slashes * 2 + 1)}"`;
      slashes = 0;
    } else {
      quoted += `${"\\".repeat(slashes)}${character}`;
      slashes = 0;
    }
  }
  return `${quoted}${"\\".repeat(slashes * 2)}"`;
}

export function runGuardedProcess(program, args, options = {}) {
  if (!program || !Array.isArray(args)) throw new Error("A program and argument list are required");
  const command = [program, ...args].join(" ");
  return runGuardedCommand(command, { ...options, nativeProgram: program, nativeArgs: args });
}
