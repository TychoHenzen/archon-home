// Resets the starts whose process died while Archon was preparing them.
//
// Archon lists such a start as under way until someone resets it, and shows
// it in the owner's attention queue with the command to run. On 2026-12-17
// that was 12 cards, and the owner had nothing to decide about any of them. A
// crash, a restart or a full disk can strand a start at any time, so every
// dispatch run looks for them and runs the command Archon gives.
//
// A reset start waits for `archon trigger drain`, which prepares it as if it
// had just fired: its binding's overlap rule drops it when a run of the same
// stage is already live.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { recoverPreparationAction } from "../../archon-shared/scripts/archon.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { shortOfRoom } from "./dispatch-room.mjs";

const RECOVER_MS = 60_000;

export const databasePath = (env = process.env) => join(env.ARCHON_HOME || join(homedir(), ".archon"), "archon.db");

// Only "no such process" proves that a process is gone: one this user may not
// signal answers EPERM and is alive. Windows gives a dead process's number to
// a new one, and such a start is left for a later run.
export function isGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

// The JSON object in a database column, or {} when it holds none.
export function objectIn(text) {
  try {
    return JSON.parse(text) ?? {};
  } catch {
    return {};
  }
}

// The starts under way whose process ran on this machine and is gone.
// ASSUMPTION: Archon has no command that names that process, so this reads the
// columns of its 0.18 to 0.20 database. A release that renames them makes the
// query throw, which the fire node's log shows.
export function lostStarts(path, { gone = isGone, host = hostname() } = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT receipt_id, binding_id, host_id, preparation_owner, preparation_process " +
          "FROM remote_agent_start_receipt_bindings WHERE preparation_status = 'preparing' ORDER BY created_at",
      )
      .all();
    return rows.flatMap((row) => {
      const owner = objectIn(row.preparation_process);
      const here = String(owner.host ?? "").toLowerCase() === host.toLowerCase();
      if (!here || !Number.isInteger(owner.pid) || !row.preparation_owner || !gone(owner.pid)) {
        return [];
      }
      return [{ receipt: row.receipt_id, binding: row.binding_id, owner: row.preparation_owner, host: row.host_id }];
    });
  } finally {
    db.close();
  }
}

// The hosts with a start that has waited to be prepared for ten minutes or
// more, which is one whose drain died. A fire's own start waits only for the
// moment before its process takes it.
export function waitingHosts(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT DISTINCT host_id FROM remote_agent_start_receipt_bindings " +
          "WHERE preparation_status = 'pending' AND host_id IS NOT NULL AND updated_at < datetime('now', '-10 minutes')",
      )
      .all();
    return rows.map((row) => row.host_id);
  } finally {
    db.close();
  }
}

// The drain prepares every reset start, which took three minutes for twelve.
// Nothing here waits for it, because a drain that is killed strands the start
// it was on. Archon gives each start one owner, so two drains that overlap
// never prepare the same one.
function startDrain(host) {
  const child = spawn("archon", ["trigger", "drain", "--host", host], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {}); // the starts stay reset, and waitingHosts finds them later
  child.unref();
}

// Two dispatch runs may find the same start. Archon resets it for the first
// and refuses the second, which then says so on stderr and goes on. A machine
// short of memory or disk keeps its lost starts, since draining them starts
// runs.
export function recoverCommand({ dir, "dry-run": dry = "false" }, seams = {}) {
  const { path = databasePath(), run = spawnSync, drain = startDrain, ...look } = seams;
  if (flagOption(dry, "dry_run") || shortOfRoom(dir) || !existsSync(path)) {
    return "";
  }
  const hosts = new Set(waitingHosts(path));
  const archon = (file, args) => run(file, args, { encoding: "utf8", timeout: RECOVER_MS });
  for (const start of lostStarts(path, look)) {
    const result = archon("archon", recoverPreparationAction(archon, start));
    const said = result.status === 0 ? "was reset" : `was not reset: ${String(result.stderr || result.error?.message).trim()}`;
    process.stderr.write(`the start of ${start.binding} whose process died ${said}\n`);
    if (result.status === 0) {
      hosts.add(start.host);
    }
  }
  hosts.forEach((host) => drain(host));
  return "";
}

runCli({ url: import.meta.url, name: "lost-starts.mjs", commands: { recover: recoverCommand } });
