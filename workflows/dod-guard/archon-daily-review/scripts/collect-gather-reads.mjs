import { installedOf, projectRepositories, readBindings, repositoryOf, runRepository } from "./bindings.mjs";
import { parkedIn } from "./issues.mjs";
import { gaveUpForWorktree, HOUR_MS, runEntry } from "./run-entries.mjs";
import { bindingOf } from "./run-nodes.mjs";
import { readOpen } from "./run-open.mjs";
import { quietOf } from "./quiet-report.mjs";
import { githubReads, readsOf } from "./run-stats.mjs";
import { liveRuns, runsListed } from "./run-reads.mjs";
import { runsOfWindow } from "./run-window.mjs";

export function readWindow(context) {
  const since = context.now - context.hours * HOUR_MS;
  const result = readPart(
    context,
    "run window",
    { runs: [], complete: false },
    () => runsOfWindow((limit) => runsListed(context.budgetedRun, [], limit), { now: context.now, since }),
    ({ runs }) => runs.length,
  );
  const listed = result.runs.filter(({ id }) => id !== context.self);
  return {
    runs: result.runs,
    listed,
    recent: listed.filter((entry) => Date.parse(entry.started_at) >= since),
    since,
    complete: result.complete,
  };
}

export function readInventory({ budgetedRun, budgetedGit, triggersDir, listed, recent, now, context }) {
  const bindings = readPart(
    context,
    "bindings",
    [],
    () => readBindings(budgetedGit, triggersDir),
    (items) => items.length,
  );
  const bound = [...new Set(bindings.map(({ repository }) => repository).filter(Boolean))];
  const installed = readPart(
    context,
    "installed workflows",
    [],
    () => installedOf(budgetedRun),
    (items) => items.length,
  );
  const projects = readPart(
    context,
    "projects",
    new Map(),
    () => projectRepositories(budgetedRun, budgetedGit),
    (items) => items.size,
  );
  const repositoryOfRun = runRepository(projects, bindings);
  const failures = recent
    .filter((entry) => entry.status === "failed" && !gaveUpForWorktree(entry))
    .map((entry) => runEntry(entry, now, repositoryOfRun));
  return {
    bindings,
    bound,
    failures,
    known: { runs: listed, bindings: bindings.map(({ id }) => id), installed },
    repositoryOfRun,
  };
}

export function readQuiet(context) {
  const { budget, run, budgetedRun, read = readsOf, self, now, since, listed, recent, inventory, tasks } = context;
  const fired = githubReads(recent.filter((entry) => bindingOf(entry) !== null), read);
  const live = readPart(context, "live runs", [], () => liveRuns(budgetedRun, self), (items) => items.length);
  const readSince = (from) =>
    runsOfWindow((limit) => runsListed(budgetedRun, [], limit), { now, since: from })
      .runs.filter(({ id }) => id !== self);
  const taskState = readPart(
    context,
    "scheduled tasks",
    null,
    () => tasks(budget.run(run)),
    (items) => items?.length ?? 0,
  );
  const result = readPart(
    context,
    "quiet status",
    { silent: [], states: [], stuck: [], tasksRead: false },
    () =>
      quietOf({
        bindings: inventory.bindings,
        runs: listed,
        recent,
        live,
        timing: { now, since, readSince },
        tasks: taskState,
        repositoryOfRun: inventory.repositoryOfRun,
      }),
    ({ silent, states, stuck }) => silent.length + states.length + stuck.length,
  );
  return { fired, result };
}

export function readParks({ bound, budget, budgetedRun, listed, context }) {
  const entries = [];
  let repositoriesRead = 0;
  let complete = true;
  for (const repository of bound) {
    if (budget.expired()) break;
    const finished = readPart(
      context,
      "park repository",
      false,
      () => {
        const result = parkedIn(budgetedRun, repository, { runs: listed, onPark: (park) => entries.push(park) });
        complete &&= result.complete;
        return true;
      },
      (read) => Number(read),
    );
    if (!finished) {
      complete = false;
      break;
    }
    repositoriesRead += 1;
  }
  return {
    entries,
    coverage: {
      complete: !budget.expired() && complete && repositoriesRead === bound.length,
      repositoriesRead,
      repositoriesTotal: bound.length,
      parksRead: entries.length,
    },
  };
}

export function readOpenRuns(context) {
  const { budget, budgetedRun, budgetedGit, now, clock, openUntil, inventory } = context;
  const result = readOpen(
    (limit) => runsListed(budgetedRun, ["--open"], limit),
    { run: budgetedRun, git: budgetedGit, now, known: inventory.known, repositoryOfRun: inventory.repositoryOfRun },
    () => !budget.expired() && clock() < openUntil,
  );
  return { ...result, gaveUp: new Set(result.runs.filter(gaveUpForWorktree).map(({ id }) => id)) };
}

export function readPackRepository(context) {
  return readPart(
    context,
    "pack repository",
    null,
    () => repositoryOf(context.budgetedGit, context.packDir),
    (repository) => Number(Boolean(repository)),
  );
}

function readPart(context, part, fallback, action, itemsRead) {
  if (context.budget.expired()) {
    context.incompleteParts.push({ part, itemsRead: itemsRead(fallback) });
    return fallback;
  }
  try {
    const value = action();
    if (context.budget.expired()) context.incompleteParts.push({ part, itemsRead: itemsRead(value) });
    return value;
  } catch (error) {
    if (!error?.collectionDeadline) throw error;
    context.incompleteParts.push({ part, itemsRead: itemsRead(fallback) });
    return fallback;
  }
}
