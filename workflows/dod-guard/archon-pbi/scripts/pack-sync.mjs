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

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isEntry } from "../../archon-shared/scripts/cli.mjs";
import { LIVE_PACK, MINUTE, TORN, readJson, fingerprint, copyOf, checkOwnCopy } from "./pack-copy.mjs";
import { firstLine, gitRunner, writeAtomic, readCheckout, fastForward } from "./pack-forward.mjs";
import { takeLock, releaseLock } from "./pack-lock.mjs";
import { nextStatus, alertDue, alertText, startAlert } from "./pack-alert.mjs";
export {
  LIVE_PACK,
  CAPTURE_MARGIN_MS,
  TORN,
  fingerprint,
  writesOf,
  writesNear,
  copyOf,
  checkOwnCopy,
} from "./pack-copy.mjs";
export { STALE_LOCK_MS, takeLock, releaseLock } from "./pack-lock.mjs";
export { ALERT_AFTER_MS, ALERT_AGAIN_MS, alertDue, alertText } from "./pack-alert.mjs";

// About 20 queue bindings tick every 15 or 30 minutes, so one fetch every
// ten minutes brings a merge live within a tick or two.
export const FETCH_EVERY_MS = 10 * MINUTE;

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

const syncedLately = ({ at }, now) => at && now() - Date.parse(at) < FETCH_EVERY_MS;

function syncOnce(git, { places, now, print }) {
  const checkout = readCheckout(git);
  const { problem } = checkout;
  return problem ? { outcome: "problem", problem } : fastForward(git, { places, now, print });
}

// Whether the last alert could not be started, clearing that record.
function takeAlertFailed({ alertFailed }) {
  const failed = existsSync(alertFailed);
  rmSync(alertFailed, { force: true });
  return failed;
}

// Writes the new status, and claims the alert by writing alertedAt when one is
// due. Returns the alert's text, or "" when none is.
function claimAlert({ previous, result, alertFailed }, { places, now, home }) {
  const at = new Date(now()).toISOString();
  const status = nextStatus(previous, result, { at, alertFailed });
  const due = alertDue(status, now());
  if (due) {
    status.alertedAt = at;
  }
  writeAtomic(places.status, `${JSON.stringify(status, null, 2)}\n`);
  return due ? alertText(status, home) : "";
}

// The part of a sync that holds the lock: it reads the status again, since
// another run may have written it after this one looked, decides, and claims
// the alert before it lets go.
function lockedSync(git, run) {
  const { places, now } = run;
  const previous = readJson(places.status, {});
  if (syncedLately(previous, now)) {
    const reason = `another run synced the pack at ${previous.at}`;
    return { result: { outcome: "skipped", reason }, alert: "" };
  }
  const alertFailed = takeAlertFailed(places);
  const result = syncOnce(git, run);
  return { result, alert: claimAlert({ previous, result, alertFailed }, run) };
}

// Starts the alert the sync claimed. A start that fails is recorded, so the
// next sync tries again.
async function raise({ alert, result }, places, { start, cwd }) {
  try {
    await start(alert, cwd);
  } catch (error) {
    writeFileSync(places.alertFailed, firstLine(error.message));
    result.alertError = firstLine(error.message);
  }
}

// Stops the sync when this run's own copy of the pack is torn.
function checkCopy(deps, places, { now, print }) {
  const writesText = existsSync(places.writes) ? readFileSync(places.writes, "utf8") : "";
  const copy = deps.copy === undefined ? copyOf(dirname(fileURLToPath(import.meta.url))) : deps.copy;
  checkOwnCopy({ copy, writesText, now: now(), print });
}

// One preflight's sync. `deps` are the tests' seams.
export async function sync({ home = LIVE_PACK, cwd = process.cwd() }, deps = {}) {
  const now = deps.now ?? Date.now;
  const print = deps.print ?? fingerprint;
  const git = deps.git ?? gitRunner(home);
  const places = placesOf(home);
  mkdirSync(places.state, { recursive: true });
  checkCopy(deps, places, { now, print });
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
    await raise(locked, places, { start: deps.alert ?? startAlert, cwd });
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

// The sync's result, with a failure other than a torn copy as a problem.
async function syncedAt(home) {
  try {
    return await sync({ home: home || LIVE_PACK });
  } catch (error) {
    if (error.code === TORN) {
      throw error;
    }
    return { outcome: "problem", problem: `pack-sync failed: ${firstLine(error.message)}` };
  }
}

// The command line: `node pack-sync.mjs sync --dir=<artifacts>`. Only a
// mixed copy of the pack exits non-zero.
async function main(argv) {
  const [command, ...rest] = argv;
  const options = Object.fromEntries(rest.map((arg) => /^--([\w-]+)=(.*)$/su.exec(arg)?.slice(1) ?? [arg, ""]));
  if (command !== "sync") {
    throw new Error(`usage: pack-sync.mjs sync [--dir=<artifacts>] [--home=<archon home>]; got ${argv.join(" ")}`);
  }
  const result = await syncedAt(options.home);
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
