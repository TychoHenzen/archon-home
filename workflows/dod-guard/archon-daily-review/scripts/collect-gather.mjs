import { collectionBudget } from "./collection-budget.mjs";
import { TRIGGERS } from "./bindings.mjs";
import { failureGroups } from "./run-entries.mjs";
import { OPEN_UNTIL_MS } from "./run-open.mjs";
import { quietStats, readsOf, workflowStats } from "./run-stats.mjs";
import { withStates } from "./quiet-report.mjs";
import { windowOf } from "./collect-report.mjs";
import {
  readInventory,
  readOpenRuns,
  readPackRepository,
  readParks,
  readQuiet,
  readWindow,
} from "./collect-gather-reads.mjs";

export function gather(options) {
  const context = contextOf(options);
  const window = readWindow(context);
  const inventory = readInventory({ ...context, ...window, context });
  const quiet = readQuiet({ ...context, ...window, inventory });
  const rows = [
    ...workflowStats(window.recent, context.read, quiet.fired.hour),
    ...quietStats(quiet.result.silent, context.read, quiet.fired.hour),
  ];
  const parks = readParks({ ...context, ...window, bound: inventory.bound, context });
  const open = readOpenRuns({ ...context, ...window, inventory });
  const packRepository = readPackRepository(context);
  const stillOpen = open.entries.filter((entry) => !open.gaveUp.has(entry.id));

  return {
    window: windowOf({ since: window.since, now: context.now, hours: context.hours }, window),
    writable: [...new Set([...inventory.bound, packRepository].filter(Boolean))],
    bindings: inventory.bindings,
    workflows: withStates(rows, quiet.result.states),
    stuck: quiet.result.stuck,
    scheduledTasksRead: quiet.result.tasksRead,
    githubReads: quiet.fired,
    failures: inventory.failures,
    failureGroups: failureGroups([...inventory.failures, ...stillOpen]),
    open: open.entries,
    openRead: open.read,
    parkRead: parks.coverage,
    collectionRead: { complete: context.incompleteParts.length === 0, parts: context.incompleteParts },
    parks: parks.entries,
  };
}

function contextOf(options) {
  const { run, git, triggersDir = TRIGGERS, packDir, now, hours, self } = options;
  const context = {
    run,
    git,
    triggersDir,
    packDir,
    now,
    hours,
    self,
    read: options.read ?? readsOf,
    clock: options.clock ?? Date.now,
    tasks: options.tasks ?? (() => null),
    budget: options.budget ?? collectionBudget({ clock: options.budgetClock ?? Date.now }),
    incompleteParts: [],
  };
  context.budgetedRun = context.budget.run(run);
  context.budgetedGit = (cwd, args, gitOptions = {}) => {
    const runWithBudget = (_command, commandArgs, timeoutOptions) =>
      git(cwd, commandArgs, { ...gitOptions, ...timeoutOptions });
    return context.budget.run(runWithBudget)("git", args);
  };
  context.openUntil = context.clock() + OPEN_UNTIL_MS;
  return context;
}
