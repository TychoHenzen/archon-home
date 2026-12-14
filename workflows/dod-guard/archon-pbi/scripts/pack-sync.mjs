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
//    ones. Each fast-forward records when it wrote, and a run whose copy
//    Archon captured inside such a window stops here, before anything reads
//    the pack. The next tick captures it again.
//    ASSUMPTION: Archon shares one captured copy among runs whose pack has
//    the same digest, and its manifest.json keeps the time of the first
//    capture, as the runs of 2026-12-13 showed. A mixed copy matches no
//    commit, so only the run that captured it ever reads it.
//
// 2. It fast-forwards ~/.archon to origin/main, at most once every
//    FETCH_EVERY_MS and never while another run is doing it. The fetch runs
//    first and the merge after it, so the window in which files change is
//    only as long as the checkout. It never fails the run: this run's pack
//    is frozen already, so a stale live pack is reported, not fatal. A
//    checkout with changes to tracked files, on another branch, or with
//    commits GitHub lacks is left alone, and once it has been stuck for
//    ALERT_AFTER_MS a pbi-queue-alert run tells the owner.
//
// The result goes to stderr and to pack-sync.json in the run's artifacts,
// never to stdout, which is the preflight node's JSON output.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
const STALE_LOCK_MS = 10 * MINUTE;
// ASSUMPTION: Archon writes captured_at within a minute of reading the
// files, so a capture this close to a write window counts as inside it.
export const CAPTURE_MARGIN_MS = MINUTE;
// A window whose run died before it wrote its end stays open this long.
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
  return { state, lock: `${state}/update.lock`, windows: `${state}/windows.jsonl`, status: `${state}/status.json` };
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

// Every write window still worth checking, as { start, end } in ms. A window
// with no end is one whose run died mid-checkout.
export function windowsOf(text, now) {
  const starts = new Map();
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    const event = (() => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })();
    if (event?.start && !event.end) {
      starts.set(event.start, { start: Date.parse(event.start), end: null, from: event.from, to: event.to });
    } else if (event?.start && event.end && starts.has(event.start)) {
      starts.get(event.start).end = Date.parse(event.end);
    }
  }
  return [...starts.values()]
    .map((window) => ({ ...window, end: window.end ?? window.start + OPEN_WINDOW_MS }))
    .filter(({ end }) => now - end < KEEP_WINDOWS_MS);
}

// The write window a capture at `capturedAt` falls in, or null.
export function tornBy(capturedAt, windows) {
  const at = Date.parse(capturedAt);
  if (Number.isNaN(at)) {
    return null;
  }
  return windows.find(({ start, end }) => at >= start - CAPTURE_MARGIN_MS && at <= end + CAPTURE_MARGIN_MS) ?? null;
}

// The manifest.json of the captured copy this script was loaded from, or
// null when it runs from a plain checkout (a test, or by hand).
export function manifestOf(scriptDir) {
  let dir = scriptDir;
  for (let depth = 0; depth < 8; depth += 1) {
    const path = join(dir, "manifest.json");
    if (existsSync(path)) {
      return readJson(path, null);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

// Throws when this run's copy of the pack was captured during a write.
export function checkOwnCopy({ manifest, windowsText, now }) {
  if (!manifest?.captured_at) {
    return;
  }
  const window = tornBy(manifest.captured_at, windowsOf(windowsText, now));
  if (window) {
    const span = `${new Date(window.start).toISOString()} to ${new Date(window.end).toISOString()}`;
    const error = new Error(
      `This run's copy of the workflow pack was captured at ${manifest.captured_at}, while ${LIVE_PACK} was ` +
        `being fast-forwarded (${span}), so it may hold files from both versions. The run stopped before ` +
        "reading anything else from it. The next tick captures the pack again.",
    );
    error.code = TORN;
    throw error;
  }
}

// True when this process took the lock. A lock older than STALE_LOCK_MS is
// a dead run's and is taken over. Any refusal other than "not there" counts
// as held: on Windows a folder being removed answers EPERM, not EEXIST.
function takeLock(lock, now) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(lock);
      return true;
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
      return false;
    }
    rmSync(lock, { recursive: true, force: true });
  }
  return false;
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

// Fetches origin's main and fast-forwards to it, recording the write window.
function fastForward(git, { places, now }) {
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
  appendFileSync(places.windows, `${JSON.stringify({ start, from, to })}\n`);
  const merged = git(["merge", "--ff-only", "--quiet", `origin/${BRANCH}`]);
  appendFileSync(places.windows, `${JSON.stringify({ start, end: new Date(now()).toISOString() })}\n`);
  if (!merged.ok) {
    return { outcome: "problem", problem: `git would not fast-forward to origin/${BRANCH}: ${merged.err}` };
  }
  return { outcome: "updated", from, to, behind };
}

// The status file carries when the pack got stuck and when the owner was
// last told, across runs of every repository's queues.
function nextStatus(previous, result, at) {
  if (result.outcome !== "problem") {
    return { at, outcome: result.outcome, problem: "", stuckSince: null, alertedAt: null };
  }
  const stuckSince = previous.problem ? (previous.stuckSince ?? at) : at;
  return { at, outcome: "problem", problem: result.problem, stuckSince, alertedAt: previous.alertedAt ?? null };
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

// One preflight's sync. `deps` are the tests' seams.
export async function sync({ home = LIVE_PACK, cwd = process.cwd() }, deps = {}) {
  const now = deps.now ?? Date.now;
  const git = deps.git ?? gitRunner(home);
  const places = placesOf(home);
  mkdirSync(places.state, { recursive: true });
  const windowsText = existsSync(places.windows) ? readFileSync(places.windows, "utf8") : "";
  const manifest = deps.manifest === undefined ? manifestOf(dirname(fileURLToPath(import.meta.url))) : deps.manifest;
  checkOwnCopy({ manifest, windowsText, now: now() });
  const previous = readJson(places.status, {});
  if (previous.at && now() - Date.parse(previous.at) < FETCH_EVERY_MS) {
    return { outcome: "skipped", reason: `another run synced the pack at ${previous.at}` };
  }
  if (!takeLock(places.lock, now)) {
    return { outcome: "skipped", reason: "another run is syncing the pack" };
  }
  try {
    const checkout = readCheckout(git);
    const result = checkout.problem ? { outcome: "problem", problem: checkout.problem } : fastForward(git, { places, now });
    const at = new Date(now()).toISOString();
    const status = nextStatus(previous, result, at);
    if (alertDue(status, now())) {
      try {
        await (deps.alert ?? startAlert)(alertText(status, home), cwd);
        status.alertedAt = at;
      } catch (error) {
        result.alertError = firstLine(error.message);
      }
    }
    writeFileSync(places.status, `${JSON.stringify(status, null, 2)}\n`);
    return result;
  } finally {
    rmSync(places.lock, { recursive: true, force: true });
  }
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
// capture inside a write window exits non-zero.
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
