// Checks a run's own frozen copy of the pack: a copy that Archon captured near
// a fast-forward, and that matches neither side of it, is torn.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// ASSUMPTION: Archon's home is ~/.archon on this machine, as dod-guard-copy.mjs assumes.
export const LIVE_PACK = join(homedir(), ".archon").replaceAll("\\", "/");
export const MINUTE = 60_000;

// ASSUMPTION: Archon writes captured_at within a minute of reading the
// files. A capture this close to a write gets its contents compared.
export const CAPTURE_MARGIN_MS = MINUTE;

// A write whose run died before it recorded its end stays open this long.
const OPEN_WINDOW_MS = 10 * MINUTE;
const KEEP_WINDOWS_MS = 48 * 60 * MINUTE;
export const TORN = "pack_torn";

export function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

// A fingerprint of every file under `root`: the sorted paths, each with the
// hash of its bytes. Archon copies the pack's bytes as they are, line endings
// included, so a frozen copy and the checkout it came from print the same.
export function fingerprint(root) {
  if (!existsSync(root)) {
    return "missing";
  }
  const entries = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        walk(path, `${name}/`);
      } else {
        entries.push(`${name}\0${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
      }
    }
  };
  walk(root, "");
  return createHash("sha256").update(entries.sort().join("\n")).digest("hex");
}

// The event on one line of the write log, or null for a blank or broken line.
function eventOn(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// Adds a write's start, or closes the write its end belongs to.
function noteWrite(writes, event) {
  if (!event?.start) {
    return;
  }
  if (!event.end) {
    writes.set(event.start, { start: Date.parse(event.start), end: null, before: event.before, after: null });
    return;
  }
  if (writes.has(event.start)) {
    Object.assign(writes.get(event.start), { end: Date.parse(event.end), after: event.after ?? null });
  }
}

// Every recorded write still worth checking, as { start, end, before, after }
// with times in ms. A write with no end is one whose run died mid-checkout:
// it stays open for OPEN_WINDOW_MS, and its `after` is unknown.
export function writesOf(text, now) {
  const writes = new Map();
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    noteWrite(writes, eventOn(line));
  }
  return [...writes.values()]
    .map((write) => ({ ...write, end: write.end ?? write.start + OPEN_WINDOW_MS }))
    .filter(({ end }) => now - end < KEEP_WINDOWS_MS);
}

// The writes a capture at `capturedAt` was close enough to that its contents
// must be compared.
export function writesNear(capturedAt, writes) {
  const at = Date.parse(capturedAt);
  if (Number.isNaN(at)) {
    return [];
  }
  return writes.filter(({ start, end }) => at >= start - CAPTURE_MARGIN_MS && at <= end + CAPTURE_MARGIN_MS);
}

// This run's frozen copy: its manifest and the folder that holds the pack's
// files, or null when the script runs from a plain checkout (a test, or by
// hand). The run's scripts sit in <copy>/global/workflows/dod-guard/...
export function copyOf(scriptDir) {
  let dir = scriptDir;
  for (let depth = 0; depth < 8; depth += 1) {
    const path = join(dir, "manifest.json");
    if (existsSync(path)) {
      const pack = join(dir, "global", "workflows");
      return existsSync(pack) ? { manifest: readJson(path, null), pack } : null;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

// Throws when this run's copy was captured near a write and matches neither
// side of it, so it may hold files from both versions. `print` fingerprints
// the copy, and is called only when a write was near.
export function checkOwnCopy({ copy, writesText, now, print = fingerprint }) {
  if (!copy?.manifest?.captured_at) {
    return;
  }
  const near = writesNear(copy.manifest.captured_at, writesOf(writesText, now));
  if (near.length === 0) {
    return;
  }
  const own = print(copy.pack);
  if (near.some(({ before, after }) => own === before || own === after)) {
    return;
  }
  const spans = near.map(({ start, end }) => `${new Date(start).toISOString()} to ${new Date(end).toISOString()}`);
  const error = new Error(
    `This run's copy of the workflow pack was captured at ${copy.manifest.captured_at}, while ${LIVE_PACK} was ` +
      `being fast-forwarded (${spans.join(", ")}), and its files match neither the pack before that nor after ` +
      "it, so it holds files from both versions. The run stopped before reading anything else from it. The " +
      "next tick captures the pack again.",
  );
  error.code = TORN;
  throw error;
}
