// daily-review's collect node: reads what Archon ran in the last day, the
// failed runs nothing has picked up, every parked issue on the bound
// repositories and every trigger binding, into digest.json.
import { mkdirSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { busyWith } from "../../archon-pbi/scripts/runs.mjs";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { flagOption } from "../../archon-shared/scripts/cli.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { installedOf, projectRepositories, readBindings, repositoryOf, runRepository, TRIGGERS } from "./bindings.mjs";
import { REPOSITORY } from "./decisions.mjs";
import { itemState, parkedIn } from "./issues.mjs";
import { failureGroups, gaveUpForWorktree, HOUR_MS, runEntry, staleOf, worktreeState } from "./run-entries.mjs";
import { files, writeJson } from "./run-files.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { githubReads, readsOf, workflowStats } from "./run-stats.mjs";
import { listingRun, runsOfWindow } from "./run-window.mjs";

const WORKFLOW = "daily-review";

const PACK_DIR = fileURLToPath(new URL("../..", import.meta.url));
// The most open runs collect reads, which collect's 10 minute timeout
// (daily-review.yaml) decides. An open run with an issue costs a GitHub lookup
// (0.9 seconds on 2026-12-14) and every one a worktree check. All 357 open runs
// on 2026-12-17, 49 of them with a lookup, took collect 81 seconds with the
// window read; 400 runs that all had a lookup would take 6 minutes. A list that
// reaches the ceiling is said to be cut.
const OPEN_LIMIT = 400;

export function gather({ run, git, triggersDir, packDir, now, hours, self, read = readsOf }) {
  const since = now - hours * HOUR_MS;
  const listing = (extra, limit) => archonJson(run, ["workflow", "runs", "--all", "--json", "--verbose", ...extra, "--limit", String(limit)]).runs;
  const { runs: newest, complete } = runsOfWindow((limit) => listing([], limit), { now, since });
  const listed = newest.filter(({ id }) => id !== self);
  const recent = listed.filter((r) => Date.parse(r.started_at) >= since);
  const bindings = readBindings(git, triggersDir);
  const bound = [...new Set(bindings.map(({ repository }) => repository).filter(Boolean))];
  const known = { runs: listed, bindings: bindings.map(({ id }) => id), installed: installedOf(run) };
  const repositoryOfRun = runRepository(projectRepositories(run, git), bindings);
  const openRuns = listing(["--open"], OPEN_LIMIT);
  const open = openRuns.map((r) => {
    const entry = runEntry(r, now, repositoryOfRun);
    const issueState = entry.issue && REPOSITORY.test(entry.project ?? "") ? itemState(run, entry.project, entry.issue) : null;
    return { ...entry, stale: staleOf(r, { ...known, issueState }), issueState, worktree: worktreeState(git, r.working_path) };
  });
  const failed = recent.filter(
    (r) => r.status === "failed" && !gaveUpForWorktree(r),
  );
  const failures = failed.map((r) => runEntry(r, now, repositoryOfRun));
  const gaveUp = new Set(openRuns.filter(gaveUpForWorktree).map((r) => r.id));
  const stillOpen = open.filter(({ id }) => !gaveUp.has(id));
  // Every fire a trigger binding started, the queues' included.
  const fired = githubReads(recent.filter((r) => bindingOf(r) !== null), read);
  return {
    window: {
      from: new Date(since).toISOString(),
      to: new Date(now).toISOString(),
      hours,
      complete,
      runsRead: newest.length,
    },
    writable: [...new Set([...bound, repositoryOf(git, packDir)].filter(Boolean))],
    bindings,
    workflows: workflowStats(recent, read, fired.hour),
    githubReads: fired,
    failures,
    failureGroups: failureGroups([...failures, ...stillOpen]),
    open,
    // A listing as long as its limit may have left runs out, and cannot tell.
    openRead: { complete: openRuns.length < OPEN_LIMIT, runsRead: openRuns.length },
    parks: bound.flatMap((repository) => parkedIn(run, repository, listed)),
  };
}

function whole(value, name, { min, max }) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`--${name} must be a whole number from ${min} to ${max}, not ${value}`);
  }
  return number;
}

// What collect says of a window whose start the reads did not reach.
const cutNote = ({ complete, runsRead }) =>
  complete ? "" : `; only the newest ${runsRead} runs were read`;

// What collect says of an open list that reached its limit.
const openCutNote = ({ complete, runsRead }) =>
  complete ? "" : `; only ${runsRead} of the failed runs nothing picked up were read`;

// What collect tells the workflow about a digest: whether a session should go
// on, and the counts its one-line reason reports.
export function collected(digest, preview = false) {
  const counts = {
    runs: digest.workflows.reduce((sum, row) => sum + row.runs, 0),
    failed: digest.failures.length,
    open: digest.open.length,
    parks: digest.parks.length,
  };
  const nothing = counts.runs === 0 && counts.open === 0 && counts.parks === 0;
  const reason =
    `${counts.runs} runs in the last ${digest.window.hours} hours ` +
    `(${counts.failed} failed), ${counts.open} failed runs nothing ` +
    `picked up, ${counts.parks} parked issues${cutNote(digest.window)}${openCutNote(digest.openRead)}`;
  const state = nothing ? "quiet" : preview ? "preview" : "ready";
  return { state, reason, ...counts };
}

export function collectCommand({ dir, hours = "24", limit = "10", "pick-only": pickOnly = "false" }) {
  const span = whole(hours, "hours", { min: 1, max: 168 });
  const max = whole(limit, "limit", { min: 0, max: 50 });
  const preview = flagOption(pickOnly, "pick_only");
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  mkdirSync(dir, { recursive: true });
  const busy = busyWith(archonJson(runProcess, ["workflow", "status", "--all", "--json"]).runs, WORKFLOW, self);
  let chosen;
  if (busy.length > 0) {
    chosen = { state: "busy", reason: `${WORKFLOW} is already running (${busy.map(({ id }) => id).join(", ")})`, runs: 0, failed: 0, open: 0, parks: 0 };
  } else {
    const digest = { ...gather({ run: listingRun, git: runGit, triggersDir: TRIGGERS, packDir: PACK_DIR, now: Date.now(), hours: span, self }), limit: max };
    writeJson(files.digest(dir), digest);
    chosen = collected(digest, preview);
  }
  writeJson(files.collected(dir), chosen);
  return JSON.stringify(chosen);
}
