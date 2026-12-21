// Pushes that never answer, for the tests of a save that stalls (#214), and a
// way to end what such a push leaves running. A git helper that outlives its
// test holds the test's folder and, on Windows, the output pipe of the test
// run, so `node --test` never finishes. A test ends them before it fails.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { git, scratch } from "../../../archon-shared/scripts/testing.mjs";

const HELPER = "git-remote-http.exe";

const OPTIONS = { encoding: "utf8", windowsHide: true, timeout: 60_000 };
const tool = (file, args) => spawnSync(file, args, OPTIONS).stdout ?? "";
const powershell = (script) => tool("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
const running = () => tool("tasklist", ["/FI", `IMAGENAME eq ${HELPER}`, "/NH"]).includes(HELPER);

// Points `origin` at a server that takes the connection and never answers it,
// and returns the port.
export async function silentRemote(t, repo) {
  const taken = new Set();
  const server = createServer((socket) => taken.add(socket));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    taken.forEach((socket) => socket.destroy());
    server.close();
  });
  const { port } = server.address();
  git(repo, ["remote", "set-url", "origin", `http://127.0.0.1:${port}/gone.git`]);
  return port;
}

// Ends the git helpers still talking to that server, found by the port in their
// command line, and returns their process ids. Windows only, where they stay
// alive; the name check first keeps the common case, no helper, fast.
export function endHelpers(port) {
  if (process.platform !== "win32" || !running()) {
    return [];
  }
  const all = `Get-CimInstance Win32_Process -Filter "Name='${HELPER}'"`;
  const ours = `Where-Object { $_.CommandLine -like '*:${port}/*' }`;
  const end = "ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }";
  return powershell(`${all} | ${ours} | ${end}`).split(/\s+/u).filter(Boolean);
}

const STALL = [
  'import { writeFileSync } from "node:fs";',
  "writeFileSync(process.argv[2], String(process.pid));",
  "setTimeout(() => {}, Number(process.argv[3]));",
  "",
].join("\n");

// Makes `origin` a remote whose receive-pack, which git starts through a shell,
// writes its process id to a file and then stays silent for `ms` milliseconds.
// Git's own limit on a slow transfer does not reach it, so only the call's
// timeout ends the push sooner. Returns a function that reads the id, 0 until
// the program has started.
export function stalledReceivePack(t, repo, ms) {
  const dir = scratch(t, "stalled-");
  const pidFile = join(dir, "pid");
  writeFileSync(join(dir, "stall.mjs"), STALL);
  const command = [process.execPath, join(dir, "stall.mjs"), pidFile].map((path) => `"${path.replaceAll("\\", "/")}"`);
  git(repo, ["config", "remote.origin.receivepack", `${command.join(" ")} ${ms}`]);
  return () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
}

export function alive(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

// Never called with 0, which `process.kill` would take for the whole process group.
export function endProcess(pid) {
  if (!pid) {
    return;
  }
  try {
    process.kill(pid);
  } catch {
    // ASSUMPTION: a process that is already gone is what this was asked for.
  }
}
