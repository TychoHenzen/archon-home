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
import { parkedIn } from "./issues.mjs";
import { failureGroups, gaveUpForWorktree, HOUR_MS, runEntry } from "./run-entries.mjs";
import { files, writeJson } from "./run-files.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { OPEN_UNTIL_MS, readOpen } from "./run-open.mjs";
import { quietOf } from "./quiet-report.mjs";
import { withStates } from "./run-quiet.mjs";
import { githubReads, quietStats, readsOf, workflowStats } from "./run-stats.mjs";
import { listingRun, runsOfWindow } from "./run-window.mjs";
import { readTasks } from "./scheduled-tasks.mjs";

const WORKFLOW = "daily-review";

const PACK_DIR = fileURLToPath(new URL("../..", import.meta.url));

// The newest `limit` runs Archon lists, narrowed by the options in `extra`.
function runsListed(run, extra, limit) {
  const args = ["workflow", "runs", "--all", "--json", "--verbose", ...extra, "--limit", String(limit)];
  return archonJson(run, args).runs;
}

// The pending and running runs Archon lists, whenever they began, up to a limit
// no machine reaches (a handful are live at once). Archon's `workflow status`
// lists running and paused runs but no pending one.
const LIVE_LIMIT = 400;
const liveRuns = (run, self) =>
  ["pending", "running"].flatMap((status) =>
    runsListed(run, ["--status", status], LIVE_LIMIT).filter((r) => r.status === status && r.id !== self),
  );

const windowOf = ({ since, now, hours }, { runs, complete }) => ({
  from: new Date(since).toISOString(),
  to: new Date(now).toISOString(),
  hours,
  complete,
  runsRead: runs.length,
});

// `tasks()` reads the machine's Archon scheduled tasks (scheduled-tasks.mjs),
// or null when they cannot be read. Its default reads none, so a test never
// reads the machine it runs on; collectCommand passes the real reader.
export function gather(options) {
  const { run, git, triggersDir, packDir, now, hours, self } = options;
  const { read = readsOf, clock = Date.now, tasks = () => null } = options;
  const openUntil = clock() + OPEN_UNTIL_MS;
  const since = now - hours * HOUR_MS;
  const { runs: newest, complete } = runsOfWindow((limit) => runsListed(run, [], limit), { now, since });
  const listed = newest.filter(({ id }) => id !== self);
  const recent = listed.filter((r) => Date.parse(r.started_at) >= since);
  const bindings = readBindings(git, triggersDir);
  const bound = [...new Set(bindings.map(({ repository }) => repository).filter(Boolean))];
  const known = { runs: listed, bindings: bindings.map(({ id }) => id), installed: installedOf(run) };
  const repositoryOfRun = runRepository(projectRepositories(run, git), bindings);
  const failures = recent
    .filter((r) => r.status === "failed" && !gaveUpForWorktree(r))
    .map((r) => runEntry(r, now, repositoryOfRun));
  // Every fire a trigger binding started, the queues' included.
  const fired = githubReads(recent.filter((r) => bindingOf(r) !== null), read);
  const live = liveRuns(run, self);
  const quiet = quietOf({ bindings, runs: listed, recent, live, now, tasks: tasks(), repositoryOfRun });
  const rows = [...workflowStats(recent, read, fired.hour), ...quietStats(quiet.silent, read, fired.hour)];
  const parks = bound.flatMap((repository) => parkedIn(run, repository, listed));
  // Read last: it is the read that can run long, so it gets the time left.
  const open = readOpen(
    (limit) => runsListed(run, ["--open"], limit),
    { run, git, now, known, repositoryOfRun },
    () => clock() < openUntil,
  );
  const gaveUp = new Set(open.runs.filter(gaveUpForWorktree).map((r) => r.id));
  const stillOpen = open.entries.filter(({ id }) => !gaveUp.has(id));
  return {
    window: windowOf({ since, now, hours }, { runs: newest, complete }),
    writable: [...new Set([...bound, repositoryOf(git, packDir)].filter(Boolean))],
    bindings,
    workflows: withStates(rows, quiet.states),
    stuck: quiet.stuck,
    scheduledTasksRead: quiet.tasksRead,
    githubReads: fired,
    failures,
    failureGroups: failureGroups([...failures, ...stillOpen]),
    open: open.entries,
    openRead: open.read,
    parks,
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

// What collect says of an open list it did not read whole.
const openCutNote = ({ complete, runsRead }) =>
  complete ? "" : `; only ${runsRead} of the failed runs nothing picked up were read`;

// The bindings that stopped and the runs that are stuck, which a quiet day
// still reports.
const quietCounts = (digest) => ({
  stopped: digest.workflows.filter((row) => row.stopped).length,
  stuck: (digest.stuck ?? []).length,
});

// What collect tells the workflow about a digest: whether a session should go
// on, and the counts its one-line reason reports.
export function collected(digest, preview = false) {
  const counts = {
    runs: digest.workflows.reduce((sum, row) => sum + row.runs, 0),
    failed: digest.failures.length,
    open: digest.open.length,
    parks: digest.parks.length,
  };
  const { stopped, stuck } = quietCounts(digest);
  const nothing = counts.runs + counts.open + counts.parks + stopped + stuck === 0;
  const quietNote = stopped + stuck === 0 ? "" : `, ${stopped} stopped bindings, ${stuck} stuck runs`;
  const reason =
    `${counts.runs} runs in the last ${digest.window.hours} hours ` +
    `(${counts.failed} failed), ${counts.open} failed runs nothing ` +
    `picked up, ${counts.parks} parked issues${quietNote}${cutNote(digest.window)}${openCutNote(digest.openRead)}`;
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
    const digest = { ...gather({ run: listingRun, git: runGit, triggersDir: TRIGGERS, packDir: PACK_DIR, now: Date.now(), hours: span, self, tasks: readTasks }), limit: max };
    writeJson(files.digest(dir), digest);
    chosen = collected(digest, preview);
  }
  writeJson(files.collected(dir), chosen);
  return JSON.stringify(chosen);
}
