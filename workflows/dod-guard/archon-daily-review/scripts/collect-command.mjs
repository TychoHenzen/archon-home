import { mkdirSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { busyWith } from "../../archon-pbi/scripts/runs.mjs";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { flagOption } from "../../archon-shared/scripts/cli.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { TRIGGERS } from "./bindings.mjs";
import { collectionBudget } from "./collection-budget.mjs";
import { gather } from "./collect-gather.mjs";
import { collected } from "./collect-report.mjs";
import { readTasks } from "./scheduled-tasks.mjs";
import { files, writeJson } from "./run-files.mjs";

const WORKFLOW = "daily-review";
const PACK_DIR = fileURLToPath(new URL("../..", import.meta.url));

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
  const busy = readPartForCollect(
    budget,
    () => busyWith(archonJson(budgetedRun, ["workflow", "status", "--all", "--json"]).runs, WORKFLOW, self),
  );
  const chosen = busy?.length
    ? busyResult(busy)
    : completeCollection({ dir, run, git, triggersDir, packDir, now, span, max, self, tasks, budget, preview });
  writeJson(files.collected(dir), chosen);
  return JSON.stringify(chosen);
}

function completeCollection({ dir, run, git, triggersDir, packDir, now, span, max, self, tasks, budget, preview }) {
  const digest = {
    ...gather({
      run,
      git,
      triggersDir,
      packDir,
      now,
      budget,
      hours: span,
      self,
      tasks: (runWithBudget) => tasks({ spawn: (command, args, options) => runWithBudget(command, args, options) }),
    }),
    limit: max,
  };
  writeJson(files.digest(dir), digest);
  return collected(digest, preview);
}

function busyResult(busy) {
  const reason = `${WORKFLOW} is already running (${busy.map(({ id }) => id).join(", ")})`;
  return { state: "busy", reason, runs: 0, failed: 0, open: 0, parks: 0 };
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

function whole(value, name, { min, max }) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`--${name} must be a whole number from ${min} to ${max}, not ${value}`);
  }
  return number;
}
