// A busy or idle build preview may skip the tick and its park sweep. Dispatch
// uses an existing fresh preview to retry first automatic holds independently.
// Questions, waits and stuck parks stay with the ordinary sweep; no new work starts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { classify } from "./queue.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";
import { liveRunsOf } from "./run-list.mjs";
import { LIVE, planningDispatch, runId } from "./runs.mjs";

const live = (runs) => runs.filter(({ status }) => LIVE.has(status));

// A build tick and this fallback must not sweep together. A build worker has
// already left its tick and holds only its own root. Unknown owner data is
// conservatively held back rather than guessed.
function isOwnPlanningDispatch(run, self) {
  return run.id === self && LIVE.has(run.status)
    && run.workflow_name === "pbi-dispatch" && run.active_nodes?.includes("plan");
}

function canSweep(active, self, mode) {
  const own = active.some((run) => isOwnPlanningDispatch(run, self));
  const queueTick = ({ workflow_name }) => /^pbi-(?:build|refine)-queue$/u.test(workflow_name);
  const another = planningDispatch(active, self) || active.some(queueTick);
  const worker = active.some(({ workflow_name }) => workflow_name === "pbi-build-work");
  return own && !another && worker === (mode === "busy");
}
const worker = ({ workflow_name }) => /^pbi-(?:(?:build|refine|merge)-work|ask)$/u.test(workflow_name);
const numberOf = (run) => Number(run.metadata?.inputs?.issue);
const validNumber = (number) => Number.isSafeInteger(number) && number > 0;

// Merge's separate tick may close a delivered root. With one active, only
// roots explicitly without linked or numbered pull requests can be retried.
function unlinkedMember(snapshot, number) {
  const item = snapshot.items.find(({ content }) =>
    content?.number === number && content.repository === snapshot.repository);
  const linked = item?.fields?.find(({ name }) => name === "Linked pull requests")?.value;
  const prefix = `codex/${number}-`;
  const numbered = snapshot.pullRequests.some((pull) => pull.head?.ref?.startsWith(prefix));
  return Array.isArray(linked) && !linked.length && !numbered;
}
function mergeSafe(groups, snapshot, active) {
  if (!active.some(({ workflow_name }) => workflow_name === "pbi-merge-queue")) return groups;
  return groups.filter((group) => group.openPullRequest === false && Array.isArray(group.members)
    && group.members.every((number) => unlinkedMember(snapshot, number)));
}

export function retryPlan({ snapshot, repository, runs, self, mode = "busy" }) {
  const active = live(runs);
  if (!canSweep(active, self, mode) || active.some((run) => worker(run) && !validNumber(numberOf(run)))) {
    return [];
  }
  const blocked = new Set(active.map(numberOf).filter(validNumber));
  const { groups } = classify(snapshot, { repository });
  const eligible = mergeSafe(groups, snapshot, active);
  return reaskPlan({ groups: eligible, issues: snapshot.issues, asking: blocked }).filter(({ act }) => act === "retry");
}

// The preview's cache is fresh only when it left a complete annotated.json.
// An offline, memory-starved or otherwise failed preview has no such file.
function previewSnapshot({ dir, repository, mode }) {
  if (!["busy", "idle"].includes(mode)) throw new Error("unknown retry mode");
  const source = mode === "idle" ? "build" : "refine";
  const picked = join(dir, "dispatch", source, "annotated.json");
  if (!existsSync(picked)) {
    return null;
  }
  const snapshot = JSON.parse(readFileSync(picked, "utf8"));
  if (snapshot.repository !== repository) {
    throw new Error("queue preview belongs to another repository");
  }
  return snapshot;
}

export function retryCommand(args, { runs = liveRunsOf, perform = sweep, self = runId } = {}) {
  const { repository, mode = "busy" } = args;
  const snapshot = previewSnapshot({ ...args, mode });
  if (!snapshot) return { skipped: "no fresh queue preview snapshot" };
  const cwd = process.cwd();
  const context = { snapshot, repository, self: self(), mode };
  const plan = retryPlan({ ...context, runs: runs(cwd) });
  if (plan.length === 0) {
    return { skipped: "no unowned first automatic hold" };
  }
  const confirmed = retryPlan({ ...context, runs: runs(cwd) });
  if (JSON.stringify(confirmed) !== JSON.stringify(plan)) {
    return { skipped: "queue ownership changed before retry" };
  }
  return perform({ plan, repository, cwd, deadline: Date.now() + BUDGET_MS });
}

runCli({
  url: import.meta.url, name: "dispatch-retry.mjs",
  commands: { retry: (args) => JSON.stringify(retryCommand(args)) },
});
