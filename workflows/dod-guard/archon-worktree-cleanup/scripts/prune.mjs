// Removes the artifact folders of finished Archon runs that nothing has
// written to for IDLE_DAYS days.
//
// Archon writes each run's artifacts to
// workspaces/<owner>/<project>/artifacts/runs/<run id> under its home and
// never removes them. This takes every such folder idle for IDLE_DAYS days,
// asks Archon for that run's record just before it would delete, and removes
// the folder only when the run has finished. A live run's folder stays, and so
// does one whose status Archon could not give; the report lists both.
//
// The delete never follows a link. workspaces/<owner>/<project>/source is a
// junction to the live repository, and a recursive delete that enters one
// empties the repository. So only a path of exactly that shape is deleted,
// its real path must be the path itself (no folder on the way is a link), and
// a link inside it is unlinked, never entered. This is the walk of
// Remove-TreeSafe in ~/.claude/maintenance/cruft-sweep.ps1, in Node.
import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { flagOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { REPORTS, runArchon, samePath, saveReport } from "./cleanup.mjs";
import { failureSentence } from "./failures.mjs";

export const IDLE_DAYS = 3;
const DAY_MS = 86_400_000;
export const WORKSPACES = join(homedir(), ".archon", "workspaces");
// Archon names some runs by a UUID and some by 32 hex digits; folders of both
// kinds are on disk.
const RUN_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;
// Archon 0.16's run statuses, as `workflow runs --json` counts them.
// ASSUMPTION: a failed run counts as finished, as the request that added this
// step asked, although Archon can still resume it (`workflow resume`) or start
// a run that adopts it (`--adopt`). One resumed, or first adopted, after its
// folder sat idle for IDLE_DAYS days finds its artifacts gone; daily-review
// looks at every such run once a day before that. A finished run a live run
// has already adopted keeps its folder (claimedRuns).
const FINISHED = new Set(["completed", "failed", "cancelled"]);
export const LIVE = new Set(["pending", "running", "paused"]);

// ASSUMPTION: Node's readdir marks every Windows reparse point as a link, not
// only symlinks and junctions, since libuv types a directory entry from its
// FILE_ATTRIBUTE_REPARSE_POINT bit. That is the test Remove-TreeSafe makes, so
// no walk here ever enters one.
const entriesOf = (dir) => readdirSync(dir, { withFileTypes: true });
const plainDir = (entry) => entry.isDirectory() && !entry.isSymbolicLink();
const plainDirsIn = (dir) => entriesOf(dir).filter(plainDir).map(({ name }) => name);

// Every folder at <workspaces>/<owner>/<project>/artifacts/runs/<id>, reached
// through plain folders only. An entry of runs/ that is no run id, or is a
// link or a file, is listed under odd and never touched.
export function runFolders(workspaces) {
  const folders = [];
  const odd = [];
  for (const owner of plainDirsIn(workspaces)) {
    for (const name of plainDirsIn(join(workspaces, owner))) {
      const project = `${owner}/${name}`;
      const artifacts = join(workspaces, owner, name, "artifacts");
      if (!plainDirsIn(join(workspaces, owner, name)).includes("artifacts")) continue;
      if (!plainDirsIn(artifacts).includes("runs")) continue;
      for (const entry of entriesOf(join(artifacts, "runs"))) {
        const run = entry.name;
        if (!RUN_ID.test(run)) {
          odd.push({ project, run, reason: "not a run id" });
        } else if (!plainDir(entry)) {
          odd.push({ project, run, reason: "not a plain folder" });
        } else {
          folders.push({ project, run, path: join(artifacts, "runs", run) });
        }
      }
    }
  }
  return { folders, odd };
}

// Whether the folder, or anything below it, was written after `cutoff`. A
// link counts by its own time and is not entered. Stops at the first write.
export function touchedSince(path, cutoff) {
  if (lstatSync(path).mtimeMs > cutoff) return true;
  const stack = [path];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of entriesOf(dir)) {
      const child = join(dir, entry.name);
      if (lstatSync(child).mtimeMs > cutoff) return true;
      if (plainDir(entry)) stack.push(child);
    }
  }
  return false;
}

// Throws unless `path` is <workspaces>/<owner>/<project>/artifacts/runs/<id>
// and its real path is that same path below the real workspaces folder, so no
// folder on the way to it is a junction or symlink.
export function guardRunPath(workspaces, path) {
  const parts = relative(workspaces, path).split(/[\\/]/u);
  const shaped =
    parts.length === 5 &&
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    parts[2] === "artifacts" &&
    parts[3] === "runs" &&
    RUN_ID.test(parts[4]);
  if (!shaped) {
    throw new Error(`refusing ${path}: it is not <owner>/<project>/artifacts/runs/<run id> under ${workspaces}`);
  }
  const real = realpathSync.native(path);
  if (!samePath(real, join(realpathSync.native(workspaces), ...parts))) {
    throw new Error(`refusing ${path}: it leads to ${real}`);
  }
}

// A link to a folder (junction or symlink) goes with unlink. Any other folder
// reparse point refuses unlink and goes with rmdir, which removes the point
// itself and never what is behind it.
function unlinkLink(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EISDIR") throw error;
    rmdirSync(path);
  }
}

// Deletes a folder deepest first and returns the bytes freed and what would
// not go. A link is unlinked and never entered, so its target keeps
// everything. A locked file stays and is listed; the rest still goes. With
// dryRun nothing is deleted and bytes counts what would be freed.
export function removeTree(path, { dryRun = false } = {}) {
  const result = { bytes: 0, errors: [] };
  const attempt = (where, action) => {
    try {
      action();
      return true;
    } catch (error) {
      result.errors.push(`${where}: ${error.code ?? error.message}`);
      return false;
    }
  };
  const stack = [{ dir: path, emptied: false }];
  while (stack.length > 0) {
    const { dir, emptied } = stack.pop();
    if (emptied) {
      if (!dryRun) attempt(dir, () => rmdirSync(dir));
      continue;
    }
    stack.push({ dir, emptied: true });
    let entries = [];
    if (!attempt(dir, () => (entries = entriesOf(dir)))) continue;
    for (const entry of entries) {
      const child = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (!dryRun) attempt(child, () => unlinkLink(child));
      } else if (entry.isDirectory()) {
        stack.push({ dir: child, emptied: false });
      } else {
        let size = 0;
        attempt(child, () => (size = lstatSync(child).size));
        if (dryRun || attempt(child, () => unlinkSync(child))) result.bytes += size;
      }
    }
  }
  return result;
}

// Archon's word on one run: { status } from its record, { orphan } when it has
// no such run, or { unknown } with the reason it could not say.
// ASSUMPTION: `workflow get` answers not_found only for an id Archon has no
// run of in any project; it found runs of every project from any checkout.
export function statusOf(archon, run) {
  let record;
  try {
    record = archonJson((_command, args) => archon(args), ["workflow", "get", run, "--json"]);
  } catch (error) {
    return error.archonError === "not_found" ? { orphan: true } : { unknown: error.message };
  }
  if (record?.id !== run || typeof record.status !== "string") {
    return { unknown: `Archon's record of ${run} has no status` };
  }
  return { status: record.status, root: typeof record.output_root === "string" ? record.output_root : null };
}

// The finished runs a live run still reads, each with the run that reads it.
// A run started with --adopt reads the adopted run's artifacts folder in
// place ($ADOPTED_RUN_DIR), and a child run is named by its parent_run_id.
// ASSUMPTION: Archon's live listing names every run a live run reads through
// these two fields; it reads no other run's folder.
export function claimedRuns(archon) {
  const { runs = [] } = archonJson((_command, args) => archon(args), ["workflow", "status", "--all", "--json"]);
  const claimed = new Map();
  for (const run of runs.filter(({ status }) => LIVE.has(status))) {
    for (const source of [run.adopted_from_run_id, run.parent_run_id]) {
      if (typeof source === "string" && source !== "") claimed.set(source, run.id);
    }
  }
  return claimed;
}

// What to do with one idle folder: { remove } with the status it goes for,
// { keep } with a reason, or { unknown } with why its status is unclear.
function verdictOf(found, { projectRoot, claimant }) {
  // ASSUMPTION: a folder Archon has no run of (an orphan) goes as a finished
  // run's does once idle IDLE_DAYS days. No run can resume or adopt it, and
  // nothing else in Archon reads it, so it would otherwise stay for good.
  if (found.orphan) return { remove: "orphan" };
  if (found.unknown) return { unknown: found.unknown };
  if (found.root && !samePath(found.root, projectRoot)) {
    return { unknown: `Archon keeps this run's output under ${found.root}, not this project` };
  }
  if (LIVE.has(found.status)) return { keep: `the run is ${found.status}` };
  if (FINISHED.has(found.status)) {
    return claimant ? { keep: `live run ${claimant} reads it` } : { remove: found.status };
  }
  return { unknown: `Archon says the run is ${found.status}, which is neither finished nor live` };
}

export function pruneRuns({ archon = runArchon, workspaces = WORKSPACES, now = Date.now(), dryRun = false } = {}) {
  const cutoff = now - IDLE_DAYS * DAY_MS;
  const { folders, odd } = runFolders(workspaces);
  const claimed = claimedRuns(archon);
  const report = { dryRun, idleDays: IDLE_DAYS, removed: [], kept: [...odd], unknown: [], failed: [], recent: 0, bytes: 0 };
  for (const { project, run, path } of folders) {
    try {
      if (touchedSince(path, cutoff)) {
        report.recent += 1;
        continue;
      }
    } catch (error) {
      report.unknown.push({ project, run, reason: `its files could not be read: ${error.code ?? error.message}` });
      continue;
    }
    const projectRoot = join(workspaces, ...project.split("/"));
    const verdict = verdictOf(statusOf(archon, run), { projectRoot, claimant: claimed.get(run) });
    if (verdict.keep) {
      report.kept.push({ project, run, reason: verdict.keep });
      continue;
    }
    if (verdict.unknown) {
      report.unknown.push({ project, run, reason: verdict.unknown });
      continue;
    }
    try {
      guardRunPath(workspaces, path);
    } catch (error) {
      report.failed.push({ project, run, status: verdict.remove, error: error.message });
      continue;
    }
    const { bytes, errors } = removeTree(path, { dryRun });
    report.bytes += bytes;
    if (errors.length > 0) {
      const error = `${errors.length} could not be removed, first ${errors.slice(0, 3).join("; ")}`;
      report.failed.push({ project, run, status: verdict.remove, bytes, error });
    } else {
      report.removed.push({ project, run, status: verdict.remove, bytes });
    }
  }
  return report;
}

runCli({
  url: import.meta.url,
  name: "prune.mjs",
  commands: {
    // --dry-run=true removes nothing and reports what would go and its size.
    run: (args) => {
      const report = pruneRuns({ dryRun: flagOption(args["dry-run"] ?? "false", "--dry-run") });
      if (args.dir) saveReport(args.dir, REPORTS.runs, report);
      const err = failureSentence(report.failed, ["run folder", "run folders"]);
      return { out: JSON.stringify(report, null, 2), code: err ? 1 : 0, err };
    },
  },
});
