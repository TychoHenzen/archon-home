// Counts the GitHub requests one script process makes, so a run can say how much of the owner's hourly
// GitHub budget it used. GitHub gives one user 5000 charged requests an hour, and on 2026-12-02 the queue
// fires ran it out. daily-review sums each run's lines per binding, over the day and in its busiest hour.
//
// `charged` counts the requests GitHub takes from the hourly budget, and
// `free` the ones it does not: a 304 Not Modified answer to a conditional
// read, and `gh api rate_limit`. A read through gh-read.mjs is charged, a
// GraphQL query as one request whatever its points. The closure snapshot
// reports its own counts (snapshot.mjs); `uncounted` counts the snapshots
// that failed and reported none. Reads by an agent session or a dod-guard
// script other than the closure snapshot are not counted here.
//
// A process that imports this module saves its line to the run's reads file when it exits, so a script
// records its reads with no call of its own. A process under `node --test`, or one a test started, saves
// nothing: its counts are a test's stubs, and a build running the tests inside a run would add them to
// the run's reads.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";

export const READS_FILE = "github-reads.jsonl";

const whole = (value) => (Number.isInteger(value) && value > 0 ? value : 0);
const countsOf = ({ charged, free, uncounted }) => ({
  charged: whole(charged),
  free: whole(free),
  uncounted: whole(uncounted),
});
const tally = countsOf({});

export function countRequests(counts = {}) {
  for (const [name, value] of Object.entries(countsOf(counts))) {
    tally[name] += value;
  }
}

export function counted() {
  return { ...tally };
}

// For the tests, which count one call at a time.
export function resetTally() {
  Object.assign(tally, countsOf({}));
}

// The run's reads file, or "" outside a run. Archon gives every bash node LOG_DIR and WORKFLOW_ID and
// writes the run's log to <LOG_DIR>/<WORKFLOW_ID>.jsonl (limit.mjs).
// ASSUMPTION: LOG_DIR is <output_root>/logs and the run's $ARTIFACTS_DIR is
// <output_root>/artifacts/runs/<WORKFLOW_ID>, which is where idle.mjs reads a run's pick.json too.
export function readsPath(env = process.env) {
  const { LOG_DIR: logs, WORKFLOW_ID: id } = env;
  return logs && id ? join(dirname(logs), "artifacts", "runs", id, READS_FILE) : "";
}

// Adds one line for this process to the run's reads file when it made any request. A file that cannot be
// written loses only this line, so the command's own result stands.
export function saveTally({ script, command, at = new Date().toISOString(), path = readsPath() }) {
  const { charged, free, uncounted } = tally;
  if (!path || charged + free + uncounted === 0) {
    return false;
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    const line = { at, script, command, ...tally };
    appendFileSync(path, `${JSON.stringify(line)}\n`);
    return true;
  } catch {
    return false;
  }
}

process.once("exit", () => {
  if (!process.env.NODE_TEST_CONTEXT) {
    saveTally({ script: basename(process.argv[1] ?? ""), command: process.argv[2] ?? "" });
  }
});

// The lines a run's reads file holds, or null when the run left none. A line that does not read is
// passed over.
export function readTally(path) {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return readFileSync(path, "utf8")
      .split(/\r?\n/u)
      .filter(Boolean)
      .flatMap((line) => {
        try {
          const { at, ...counts } = JSON.parse(line);
          return typeof at === "string" ? [{ at, ...countsOf(counts) }] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return null;
  }
}
