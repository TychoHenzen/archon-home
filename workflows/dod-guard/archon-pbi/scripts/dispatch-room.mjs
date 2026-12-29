// Whether the machine has room for the runs a dispatch run would start.
//
// Queue ticks already skip when memory is short (pbi-pick.mjs), but the
// dispatch run started the other stages whatever the machine had left. On
// 2026-12-17 it did so with 335 MB of memory left and then with a full disk,
// and 14 runs and starts died of it. So the run asks once, before it plans, and
// plans to start nothing while memory or disk is short. The next fire asks
// again, and nothing is recorded as started, so no stage loses its turn.
//
// Memory comes back by itself, and disk space does not, so a full disk also
// starts one pbi-queue-alert, which tells the owner once a day at most.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { DISK_RESERVE_MB, diskShortfall, freeDiskMb } from "../../archon-shared/scripts/disk.mjs";
import { headroomMb, memoryShortfall } from "../../archon-shared/scripts/memory.mjs";
import { mainCheckout, startRun } from "./ask.mjs";
import { stateDir } from "./dispatch-state.mjs";

export const ALERT_AGAIN_MS = 24 * 60 * 60_000;

const roomFile = (dir) => join(dir, "dispatch", "room.json");

// Why this run starts nothing, as `check` saved it, or "" when there is room
// or nothing was checked.
export function shortOfRoom(dir) {
  const file = roomFile(dir);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).short ?? "") : "";
}

export function alertText(freeMb) {
  const gb = (mb) => (mb / 1024).toFixed(1);
  return [
    `The disk has ${gb(freeMb)} GB free, so the queues have stopped starting work.`,
    `They start again by themselves at the next tick once ${gb(DISK_RESERVE_MB)} GB or more is free. Runs already ` +
      "under way carry on, and fail if the disk fills up.",
    "To fix it, free some space on the drive. This alert changes nothing by itself. Mark it as seen once you have " +
      "looked; it comes back after a day if the disk is still that full.",
  ].join("\n\n");
}

const startAlert = (repository, message) => {
  const inputs = [`repository=${repository}`, "queue=disk", `message=${message}`];
  return startRun("pbi-queue-alert", inputs, mainCheckout(process.cwd()));
};

// Tells the owner that the disk is short. One file serves every repository's
// dispatch run, since they share the disk. It is written before the alert
// starts, so a disk too full to write it raises no alert at every fire. It is
// removed when the alert could not start, and once twice the reserve is free,
// so a disk that hovers around the reserve does not alert at every dip.
export function warnDisk({ short, freeMb, repository, state, now }, start = startAlert) {
  const file = join(state, "disk-alert");
  if (!short) {
    if (freeMb >= 2 * DISK_RESERVE_MB) {
      rmSync(file, { force: true });
    }
    return false;
  }
  if (existsSync(file) && now - Number(readFileSync(file, "utf8")) < ALERT_AGAIN_MS) {
    return false;
  }
  mkdirSync(state, { recursive: true });
  writeFileSync(file, String(now));
  try {
    start(repository, alertText(freeMb));
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
  return true;
}

// Saves the answer for plan and for lost-starts.mjs. An alert that cannot be
// started is said on stderr and does not fail the run.
export function checkCommand({ dir, repository, "dry-run": dry = "false" }, seams = {}) {
  const { freeMb = freeDiskMb(), readMemory = headroomMb, state = stateDir(), now = Date.now(), start } = seams;
  let memoryMb;
  let memoryError;
  try {
    memoryMb = readMemory();
  } catch (error) {
    memoryError = error;
  }
  const disk = diskShortfall(freeMb);
  const retry = "dispatch will try again on the next scheduled run";
  const memory = memoryError
    ? memoryError.code === "ETIMEDOUT"
      ? `Windows available commit memory check timed out, so ${retry}`
      : `Windows did not report available commit memory, so ${retry}`
    : memoryMb === null || memoryMb === undefined
      ? `Windows did not report available commit memory, so ${retry}`
      : memoryShortfall(memoryMb);
  const short = disk || memory;
  mkdirSync(join(dir, "dispatch"), { recursive: true });
  writeFileSync(roomFile(dir), `${JSON.stringify({ short, freeDiskMb: freeMb, headroomMb: memoryMb })}\n`);
  if (!flagOption(dry, "dry_run")) {
    try {
      warnDisk({ short: disk, freeMb, repository, state, now }, start);
    } catch (error) {
      process.stderr.write(`the disk alert could not be started: ${error.message}\n`);
    }
  }
  return "";
}

runCli({ url: import.meta.url, name: "dispatch-room.mjs", commands: { check: checkCommand } });
