// Keeps the live pack, the ~/.archon checkout of archon-home that every queue
// run loads its workflows from, at archon-home's main on GitHub. Nothing else
// moves it: on 2026-12-14 it was 44 commits behind, so every fix the
// archon-home merge queue had merged was running nowhere.
//
// Every ticking queue's preflight runs `sync` right after the dod-guard pin,
// because its alert loads ask.mjs, which loads dod-guard, and before the
// preflight check reads the rest of the pack. It does two things.
//
// 1. It checks this run's own copy of the pack. Archon freezes the pack when
//    a run starts, and it takes no lock, so a run that starts while a
//    fast-forward is rewriting files can freeze some old files and some new
//    ones. Each fast-forward records when it wrote and a fingerprint of the
//    pack's files before and after. A run whose copy Archon captured near
//    such a write, and whose files match neither fingerprint, stops here
//    before anything else reads the pack. The next tick captures it again.
//    ASSUMPTION: a run's frozen copy holds, under global/workflows, the same
//    files with the same bytes as ~/.archon/workflows, as the copies of
//    2026-12-14 did, and its manifest.json says when Archon first captured
//    it. Archon shares one copy among runs whose pack has the same digest, so
//    the check compares contents, never time alone: a clean copy captured
//    just after a write must pass, or every later run sharing it would stop.
//
// 2. It fast-forwards ~/.archon to origin/main, at most once every
//    FETCH_EVERY_MS and never while another run holds the lock. The fetch
//    runs first and the merge after it, so files change only for as long as
//    the checkout takes. It never fails the run: this run's pack is frozen
//    already, so a stale live pack is reported, not fatal. A checkout with
//    changes to tracked files, on another branch, or with commits GitHub
//    lacks is left alone, and once it has been stuck for ALERT_AFTER_MS a
//    pbi-queue-alert run tells the owner.
//
// The result goes to stderr and to pack-sync.json in the run's artifacts,
// never to stdout, which is the preflight node's JSON output.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isEntry } from "../../archon-shared/scripts/cli.mjs";

// ASSUMPTION: Archon's home is ~/.archon on this machine, as dod-guard-copy.mjs assumes.
export const LIVE_PACK = join(homedir(), ".archon").replaceAll("\\", "/");
const MINUTE = 60_000;
// About 20 queue bindings tick every 15 or 30 minutes, so one fetch every
// ten minutes brings a merge live within a tick or two.
export const FETCH_EVERY_MS = 10 * MINUTE;
// A fetch and a fast-forward take seconds, so a lock this old is a dead run's.
export const STALE_LOCK_MS = 10 * MINUTE;
// ASSUMPTION: Archon writes captured_at within a minute of reading the
// files. A capture this close to a write gets its contents compared.
export const CAPTURE_MARGIN_MS = MINUTE;
// A write whose run died before it recorded its end stays open this long.
const OPEN_WINDOW_MS = 10 * MINUTE;
const KEEP_WINDOWS_MS = 48 * 60 * MINUTE;
export const ALERT_AFTER_MS = 2 * 60 * MINUTE;
// A stuck pack that is still stuck raises the alert again after this long.
export const ALERT_AGAIN_MS = 8 * 60 * MINUTE;
const GIT_TIMEOUT_MS = 2 * MINUTE;
const BRANCH = "main";
export const TORN = "pack_torn";

export const placesOf = (home) => {
  const state = `${home}/pack-sync`;
  return {
    pack: `${home}/workflows`,
    state,
    lock: `${state}/update.lock`,
    writes: `${state}/windows.jsonl`,
    status: `${state}/status.json`,
    alertFailed: `${state}/alert-failed`,
  };
};

const firstLine = (text) => String(text ?? "").trim().split(/\r?\n/u)[0].slice(0, 300);

function gitRunner(home) {
  return (args) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    const result = spawnSync("git", ["-C", home, ...args], { encoding: "utf8", env, timeout: GIT_TIMEOUT_MS });
    const err = result.error ? result.error.message : result.stderr;
    const raw = String(result.stdout ?? "");
    return { ok: result.status === 0, out: raw.trim(), raw, err: firstLine(err) };
  };
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

// Written to a temporary name and renamed over the file, so a reader never
// sees it half written.
function writeAtomic(path, text) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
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

// Every recorded write still worth checking, as { start, end, before, after }
// with times in ms. A write with no end is one whose run died mid-checkout:
// it stays open for OPEN_WINDOW_MS, and its `after` is unknown.
export function writesOf(text, now) {
  const writes = new Map();
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    let event = null;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!event?.start) {
      continue;
    }
    if (!event.end) {
      writes.set(event.start, { start: Date.parse(event.start), end: null, before: event.before, after: null });
    } else if (writes.has(event.start)) {
      Object.assign(writes.get(event.start), { end: Date.parse(event.end), after: event.after ?? null });
    }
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

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows refuses to rename a folder for a moment while another process,
// such as a virus scanner, has something in it open.
function renameSoon(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return true;
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 4) {
        return false;
      }
      pause(100);
    }
  }
}

// The lock is a folder, and its owner's token is an empty folder inside it,
// so the lock holds no file anything could keep open. Returns the token when
// this process took the lock, or null when another run holds it. A lock
// older than STALE_LOCK_MS is a dead run's: it is renamed away first, which
// only one run can do, and only then removed. Any refusal other than "not
// there" counts as held: on Windows a folder being removed answers EPERM.
export function takeLock(lock, now) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(lock);
      mkdirSync(join(lock, token));
      return token;
    } catch (error) {
      if (error.code === "ENOENT") {
        throw error;
      }
    }
    let age = 0;
    try {
      age = now() - statSync(lock).mtimeMs;
    } catch {
      continue;
    }
    if (age < STALE_LOCK_MS) {
      return null;
    }
    const moved = `${lock}.stale-${token}`;
    if (!renameSoon(lock, moved)) {
      return null;
    }
    rmSync(moved, { recursive: true, force: true });
  }
  return null;
}

// Lets go of the lock only while it is still this run's.
export function releaseLock(lock, token) {
  if (existsSync(join(lock, token))) {
    rmSync(lock, { recursive: true, force: true });
  }
}

// Where the checkout stands, or why it cannot be fast-forwarded.
function readCheckout(git) {
  const branch = git(["branch", "--show-current"]);
  if (!branch.ok) {
    return { problem: `git could not read the checkout: ${branch.err}` };
  }
  if (branch.out !== BRANCH) {
    return { problem: `it is on ${branch.out ? `branch ${branch.out}` : "a detached HEAD"}, not ${BRANCH}` };
  }
  const changed = git(["status", "--porcelain", "--untracked-files=no"]);
  if (!changed.ok) {
    return { problem: `git could not read the checkout: ${changed.err}` };
  }
  // Each porcelain line is two status letters, a space and the path, so it is
  // read untrimmed: a trim would take the leading space of " M path".
  const files = changed.raw.split(/\r?\n/u).filter(Boolean);
  if (files.length > 0) {
    return { problem: `it has uncommitted changes to ${files.length} tracked file(s), such as ${files[0].slice(3)}` };
  }
  return {};
}

// Fetches origin's main and fast-forwards to it, recording the write with a
// fingerprint of the pack on each side of it.
function fastForward(git, { places, now, print }) {
  const fetched = git(["fetch", "--quiet", "origin", BRANCH]);
  if (!fetched.ok) {
    return { outcome: "problem", problem: `git could not fetch origin ${BRANCH}: ${fetched.err}` };
  }
  const counts = git(["rev-list", "--left-right", "--count", `HEAD...origin/${BRANCH}`]);
  const [ahead, behind] = counts.out.split(/\s+/u).map(Number);
  if (!counts.ok || Number.isNaN(ahead) || Number.isNaN(behind)) {
    return { outcome: "problem", problem: `git could not compare HEAD with origin/${BRANCH}: ${counts.err}` };
  }
  if (ahead > 0) {
    return { outcome: "problem", problem: `it has ${ahead} commit(s) that origin/${BRANCH} does not` };
  }
  if (behind === 0) {
    return { outcome: "current" };
  }
  const from = git(["rev-parse", "HEAD"]).out;
  const to = git(["rev-parse", `origin/${BRANCH}`]).out;
  const start = new Date(now()).toISOString();
  appendFileSync(places.writes, `${JSON.stringify({ start, from, to, before: print(places.pack) })}\n`);
  const merged = git(["merge", "--ff-only", "--quiet", `origin/${BRANCH}`]);
  const end = new Date(now()).toISOString();
  appendFileSync(places.writes, `${JSON.stringify({ start, end, after: print(places.pack) })}\n`);
  if (!merged.ok) {
    return { outcome: "problem", problem: `git would not fast-forward to origin/${BRANCH}: ${merged.err}` };
  }
  return { outcome: "updated", from, to, behind };
}

// The status file carries when the pack got stuck and when the owner was
// last told, across runs of every repository's queues. An alert that could
// not be started leaves alert-failed, so the next sync tries again.
function nextStatus(previous, result, at, alertFailed) {
  if (result.outcome !== "problem") {
    return { at, outcome: result.outcome, problem: "", stuckSince: null, alertedAt: null };
  }
  const stuckSince = previous.problem ? (previous.stuckSince ?? at) : at;
  const alertedAt = alertFailed ? null : (previous.alertedAt ?? null);
  return { at, outcome: "problem", problem: result.problem, stuckSince, alertedAt };
}

export function alertDue(status, now) {
  if (status.outcome !== "problem" || !status.stuckSince) {
    return false;
  }
  const stuckFor = now - Date.parse(status.stuckSince);
  const sinceAlert = status.alertedAt ? now - Date.parse(status.alertedAt) : Number.POSITIVE_INFINITY;
  return stuckFor >= ALERT_AFTER_MS && sinceAlert >= ALERT_AGAIN_MS;
}

export function alertText(status, home) {
  return [
    `The live workflow pack at ${home} has not been updated from archon-home's ${BRANCH} on GitHub since ` +
      `${status.stuckSince}, because ${status.problem}.`,
    "Every queue keeps running on the pack as it is, so pull requests merged into archon-home since then are " +
      "not running anywhere.",
    `To fix it, commit, move or undo what is in the way, then run \`git -C ${home} pull --ff-only\`. The next ` +
      "queue tick does that by itself once nothing is in the way.",
  ].join("\n\n");
}

async function startAlert(message, cwd) {
  const ask = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "ask.mjs")).href);
  const folder = ask.mainCheckout(cwd);
  return ask.startRun("pbi-queue-alert", ["repository=TychoHenzen/archon-home", "queue=pack", `message=${message}`], folder);
}

// The part of a sync that holds the lock: it reads the status again, since
// another run may have written it after this one looked, decides, and claims
// the alert by writing alertedAt before it lets go.
function lockedSync(git, { places, now, print, home }) {
  const previous = readJson(places.status, {});
  if (previous.at && now() - Date.parse(previous.at) < FETCH_EVERY_MS) {
    return { result: { outcome: "skipped", reason: `another run synced the pack at ${previous.at}` }, alert: "" };
  }
  const alertFailed = existsSync(places.alertFailed);
  rmSync(places.alertFailed, { force: true });
  const checkout = readCheckout(git);
  const result = checkout.problem ? { outcome: "problem", problem: checkout.problem } : fastForward(git, { places, now, print });
  const at = new Date(now()).toISOString();
  const status = nextStatus(previous, result, at, alertFailed);
  const due = alertDue(status, now());
  if (due) {
    status.alertedAt = at;
  }
  writeAtomic(places.status, `${JSON.stringify(status, null, 2)}\n`);
  return { result, alert: due ? alertText(status, home) : "" };
}

// One preflight's sync. `deps` are the tests' seams.
export async function sync({ home = LIVE_PACK, cwd = process.cwd() }, deps = {}) {
  const now = deps.now ?? Date.now;
  const print = deps.print ?? fingerprint;
  const git = deps.git ?? gitRunner(home);
  const places = placesOf(home);
  mkdirSync(places.state, { recursive: true });
  const writesText = existsSync(places.writes) ? readFileSync(places.writes, "utf8") : "";
  const copy = deps.copy === undefined ? copyOf(dirname(fileURLToPath(import.meta.url))) : deps.copy;
  checkOwnCopy({ copy, writesText, now: now(), print });
  const token = takeLock(places.lock, now);
  if (!token) {
    return { outcome: "skipped", reason: "another run is syncing the pack" };
  }
  let locked;
  try {
    locked = lockedSync(git, { places, now, print, home });
  } finally {
    releaseLock(places.lock, token);
  }
  // The alert starts after the lock is let go, so a slow start never holds it.
  if (locked.alert) {
    try {
      await (deps.alert ?? startAlert)(locked.alert, cwd);
    } catch (error) {
      writeFileSync(places.alertFailed, firstLine(error.message));
      locked.result.alertError = firstLine(error.message);
    }
  }
  return locked.result;
}

function describe(result) {
  const lines = {
    updated: () => `pack-sync: fast-forwarded the live pack ${result.from?.slice(0, 7)}..${result.to?.slice(0, 7)} (${result.behind} commit(s)).`,
    current: () => "pack-sync: the live pack is at origin/main.",
    skipped: () => `pack-sync: skipped, because ${result.reason}.`,
    problem: () => `pack-sync: left the live pack alone, because ${result.problem}.`,
  };
  return lines[result.outcome]();
}

// The command line: `node pack-sync.mjs sync --dir=<artifacts>`. Only a
// mixed copy of the pack exits non-zero.
async function main(argv) {
  const [command, ...rest] = argv;
  const options = Object.fromEntries(rest.map((arg) => /^--([\w-]+)=(.*)$/su.exec(arg)?.slice(1) ?? [arg, ""]));
  if (command !== "sync") {
    throw new Error(`usage: pack-sync.mjs sync [--dir=<artifacts>] [--home=<archon home>]; got ${argv.join(" ")}`);
  }
  let result;
  try {
    result = await sync({ home: options.home || LIVE_PACK });
  } catch (error) {
    if (error.code === TORN) {
      throw error;
    }
    result = { outcome: "problem", problem: `pack-sync failed: ${firstLine(error.message)}` };
  }
  process.stderr.write(`${describe(result)}\n`);
  if (options.dir) {
    // The run's own record, beside dod-guard.json.
    mkdirSync(options.dir, { recursive: true });
    writeFileSync(join(options.dir, "pack-sync.json"), `${JSON.stringify(result, null, 2)}\n`);
  }
}

// Archon starts a run's scripts through a link into its captured copy, so
// the path node was given is resolved before it is compared (cli.mjs isEntry).
if (isEntry(import.meta.url) || basename(process.argv[1] ?? "") === "pack-sync.mjs") {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`pack-sync.mjs: ${error.message}\n`);
    process.exitCode = 2;
  });
}
