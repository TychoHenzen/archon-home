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
import { collected, windowOf } from "./collect-report.mjs";
import { parkedIn } from "./issues.mjs";
import { failureGroups, gaveUpForWorktree, HOUR_MS, runEntry } from "./run-entries.mjs";
import { files, writeJson } from "./run-files.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { OPEN_UNTIL_MS, readOpen } from "./run-open.mjs";
import { quietOf, withStates } from "./quiet-report.mjs";
import { githubReads, quietStats, readsOf, workflowStats } from "./run-stats.mjs";
import { liveRuns, runsListed } from "./run-reads.mjs";
import { runsOfWindow } from "./run-window.mjs";
import { readTasks } from "./scheduled-tasks.mjs";
import { collectionBudget } from "./collection-budget.mjs";

export { collected };

const WORKFLOW = "daily-review";

const PACK_DIR = fileURLToPath(new URL("../..", import.meta.url));

// `tasks()` reads the machine's Archon scheduled tasks (scheduled-tasks.mjs),
// or null when they cannot be read. Its default reads none, so a test never
// reads the machine it runs on; collectCommand passes the real reader.
export function gather(options) {
  const { run, git, triggersDir, packDir, now, hours, self } = options;
  const { read = readsOf, clock = Date.now, tasks = () => null } = options;
  const budget = options.budget ?? collectionBudget({ clock: options.budgetClock ?? Date.now });
  const budgetedRun = budget.run(run);
  const budgetedGit = (cwd, args, options = {}) => {
    const runWithBudget = (_command, commandArgs, timeoutOptions) =>
      git(cwd, commandArgs, { ...options, ...timeoutOptions });
    return budget.run(runWithBudget)("git", args);
  };
  const readPart = (fallback, action) => {
    if (budget.expired()) return fallback;
    try {
      return action();
    } catch (error) {
      if (!error?.collectionDeadline) throw error;
      return fallback;
    }
  };
  const openUntil = clock() + OPEN_UNTIL_MS;
  const since = now - hours * HOUR_MS;
  const windowRuns = readPart({ runs: [], complete: false }, () =>
    runsOfWindow((limit) => runsListed(budgetedRun, [], limit), { now, since }),
  );
  const { runs: newest, complete } = windowRuns;
  const listed = newest.filter(({ id }) => id !== self);
  const recent = listed.filter((r) => Date.parse(r.started_at) >= since);
  const bindings = readPart([], () => readBindings(budgetedGit, triggersDir));
  const bound = [...new Set(bindings.map(({ repository }) => repository).filter(Boolean))];
  const installed = readPart([], () => installedOf(budgetedRun));
  const projects = readPart(new Map(), () => projectRepositories(budgetedRun, budgetedGit));
  const known = { runs: listed, bindings: bindings.map(({ id }) => id), installed };
  const repositoryOfRun = runRepository(projects, bindings);
  const failures = recent
    .filter((r) => r.status === "failed" && !gaveUpForWorktree(r))
    .map((r) => runEntry(r, now, repositoryOfRun));
  // Every fire a trigger binding started, the queues' included.
  const fired = githubReads(recent.filter((r) => bindingOf(r) !== null), read);
  const live = readPart([], () => liveRuns(budgetedRun, self));
  const readSince = (from) =>
    runsOfWindow((limit) => runsListed(budgetedRun, [], limit), { now, since: from }).runs.filter(({ id }) => id !== self);
  const timing = { now, since, readSince };
  const taskState = readPart(null, () => tasks(budget.run(run)));
  const quiet = readPart(
    { silent: [], states: [], stuck: [], tasksRead: false },
    () => quietOf({ bindings, runs: listed, recent, live, timing, tasks: taskState, repositoryOfRun }),
  );
  const rows = [...workflowStats(recent, read, fired.hour), ...quietStats(quiet.silent, read, fired.hour)];
  const parks = [];
  let parksRepositoriesRead = 0;
  let parksComplete = true;
  for (const repository of bound) {
    if (budget.expired()) break;
    const finished = readPart(false, () => {
      const result = parkedIn(budgetedRun, repository, listed, (park) => parks.push(park));
      parksComplete &&= result.complete;
      return true;
    });
    if (!finished) {
      parksComplete = false;
      break;
    }
    parksRepositoriesRead += 1;
  }
  const parkRead = {
    complete: !budget.expired() && parksComplete && parksRepositoriesRead === bound.length,
    repositoriesRead: parksRepositoriesRead,
    repositoriesTotal: bound.length,
    parksRead: parks.length,
  };
  // Read last: it is the read that can run long, so it gets the time left.
  const open = readOpen(
    (limit) => runsListed(budgetedRun, ["--open"], limit),
    { run: budgetedRun, git: budgetedGit, now, known, repositoryOfRun },
    () => !budget.expired() && clock() < openUntil,
  );
  const gaveUp = new Set(open.runs.filter(gaveUpForWorktree).map((r) => r.id));
  const stillOpen = open.entries.filter(({ id }) => !gaveUp.has(id));
  const packRepository = readPart(null, () => repositoryOf(budgetedGit, packDir));
  return {
    window: windowOf({ since, now, hours }, { runs: newest, complete }),
    writable: [...new Set([...bound, packRepository].filter(Boolean))],
    bindings,
    workflows: withStates(rows, quiet.states),
    stuck: quiet.stuck,
    scheduledTasksRead: quiet.tasksRead,
    githubReads: fired,
    failures,
    failureGroups: failureGroups([...failures, ...stillOpen]),
    open: open.entries,
    openRead: open.read,
    parkRead,
    collectionRead: { complete: !budget.expired() },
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

export function collectCommand(
  { dir, hours = "24", limit = "10", "pick-only": pickOnly = "false" },
  {
    run = runProcess,
    git = runGit,
    triggersDir = TRIGGERS,
    packDir = PACK_DIR,
    now = Date.now(),
    tasks = readTasks,
  } = {},
) {
  const span = whole(hours, "hours", { min: 1, max: 168 });
  const max = whole(limit, "limit", { min: 0, max: 50 });
  const preview = flagOption(pickOnly, "pick_only");
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  mkdirSync(dir, { recursive: true });
  const budget = collectionBudget();
  const budgetedRun = budget.run(run);
  const busy = readPartForCollect(budget, () =>
    busyWith(archonJson(budgetedRun, ["workflow", "status", "--all", "--json"]).runs, WORKFLOW, self),
  );
  let chosen;
  if (busy?.length > 0) {
    const reason = `${WORKFLOW} is already running (${busy.map(({ id }) => id).join(", ")})`;
    chosen = { state: "busy", reason, runs: 0, failed: 0, open: 0, parks: 0 };
  } else {
    const read = { run, git, triggersDir, packDir, now };
    const digest = {
      ...gather({
        ...read,
        budget,
        hours: span,
        self,
        tasks: (runWithBudget) =>
          tasks({
            spawn: (command, args, options) =>
              runWithBudget(command, args, options),
          }),
      }),
      limit: max,
    };
    writeJson(files.digest(dir), digest);
    chosen = collected(digest, preview);
  }
  writeJson(files.collected(dir), chosen);
  return JSON.stringify(chosen);
}

function readPartForCollect(budget, action) {
  if (budget.expired()) return null;
  try {
    return action();
  } catch (error) {
    if (!error?.collectionDeadline) throw error;
    return null;
  }
}
