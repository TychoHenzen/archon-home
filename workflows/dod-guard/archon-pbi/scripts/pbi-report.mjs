// The report node of the build, refine and merge queues and of the worker runs
// they start. It runs with trigger_rule all_done, so it also runs when the
// run's dod-guard pin failed, and then it must still say why the run stopped.
// With no pin file, dod-guard.mjs falls back to the owner's checkout, which a
// pinned run is meant never to read, and a checkout on a branch where its
// modules fail to load would crash the report. So this script, unlike pbi.mjs,
// imports only modules that load nothing from dod-guard, and
// pbi-report.test.mjs runs it with no pin file to keep it so.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { rootsOf } from "./roots.mjs";

// The Project snapshots that a run's steps saved under `dir` (queue.mjs
// takeSnapshot writes snapshot.json and annotated.json, about 3 MB each in
// December 2026), which only steps of the same run read. A run whose every
// pick found nothing (idle) or found another run of its queue at work (busy)
// drops them when it reports. Ticks like that fire several times an hour,
// and keeping their snapshots grew Archon's home by about 2 GB a day. A run
// that took or previewed a root, or closed none, keeps them for whoever
// later reads why it did what it did. A snapshot that cannot be removed is
// named on stderr and never fails the report.
const SNAPSHOT_FILES = new Set(["snapshot.json", "annotated.json"]);
const NOTHING_DONE = new Set(["idle", "busy"]);

function dropIdle(dir, closed) {
  if (closed.length === 0 || !closed.every(({ state }) => NOTHING_DONE.has(state))) {
    return;
  }
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && SNAPSHOT_FILES.has(entry.name)) {
      const path = join(entry.parentPath, entry.name);
      try {
        rmSync(path, { force: true });
      } catch (error) {
        process.stderr.write(`report kept ${path}: ${error.message.trim()}\n`);
      }
    }
  }
}

// The result of a run: the root it took, as its close reported it, or why it
// took none, and that root's issue as the list of roots.
// daily-review reads state idle or busy, the issue and a "#<n> is held"
// reason from every top-level output, and the roots list for the issue the
// run worked on. The root's full close is in roots.json.
// A run that found nothing to do also drops its Project snapshots (dropIdle).
export function reportCommand({ dir }) {
  const closed = rootsOf(dir);
  dropIdle(dir, closed);
  const taken = closed.filter(({ state }) => state === "picked");
  const last = taken.at(-1) ?? closed.at(-1) ?? { state: "none", issue: null, reason: "the run took no root; its log says why" };
  const roots = taken.map(({ issue }) => issue);
  const held = last.parked || /^#\d+ is held\b/u.test(last.reason);
  const state = last.problem ? "failed" : held ? "held" : last.state;
  return JSON.stringify({ state, issue: last.issue, reason: last.reason, roots }, null, 2);
}

runCli({ url: import.meta.url, name: "pbi-report.mjs", commands: { report: reportCommand } });
