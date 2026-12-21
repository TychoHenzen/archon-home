// Reads Archon for the ledger: the queues' trigger bindings and fires, the
// live runs with their logs and worktrees, and what ended runs left behind.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pickOf } from "./idle.mjs";
import { CAPACITY_CONFLICT, heldCapacity } from "./ledger-capacity.mjs";
import { progressOf } from "./ledger-running.mjs";

const RESOURCE = /^pbi:github\.com\/([^:]+):([a-z]+)$/u;

// The pbi trigger bindings of `repository`, one per queue. `flow` is the
// queue's flow input, "" when the binding leaves it to the default.
export function bindingsOf(files, repository) {
  const found = [];
  for (const text of files) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const match = RESOURCE.exec(parsed?.binding?.resource ?? "");
    if (match && match[1] === repository) {
      found.push({
        queue: match[2],
        name: parsed.binding.bindingId,
        workflow: parsed.binding.launch?.workflowName ?? `pbi-${match[2]}-queue`,
        cwd: parsed.binding.launch?.cwd ?? "",
        intervalSeconds: Number(parsed.schedule?.intervalSeconds ?? 0),
        resource: parsed.binding.resource,
        flow: String(parsed.binding.launch?.inputs?.flow ?? ""),
      });
    }
  }
  return found;
}

// The binding that shows whether `queue` can start a run: its own, which is
// also the one a timer fires, or the repository's dispatch binding once the
// repository starts its queues from a dispatch run. The dispatch run fires a
// queue's own binding only when the queue has work, or once an hour, so that
// binding's own newest fire says nothing about whether the queue can start.
// `binding` carries the queue's name and workflow with the dispatch binding's
// interval, and `driver` is the binding whose receipts to read.
export function triggerOf(bindings, queue) {
  const own = bindings.find((candidate) => candidate.queue === queue) ?? null;
  const dispatch = bindings.find((candidate) => candidate.workflow === "pbi-dispatch") ?? null;
  if (!own || !dispatch) {
    return { binding: own, driver: own };
  }
  return { binding: { ...own, intervalSeconds: dispatch.intervalSeconds }, driver: dispatch };
}

export function triggerFiles(home) {
  const dir = join(home, "triggers");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
    : [];
}

export const archonJson = (args, cwd) => JSON.parse(execFileSync("archon", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));

// The path Archon records for a run's log, or undefined when it says nothing.
function transcriptOf(id, cwd) {
  try {
    return archonJson(["workflow", "get", id, "--json"], cwd).transcript_path;
  } catch {
    return undefined;
  }
}

// The event on one line of the log, in a list that is empty for a blank or broken line.
function eventOn(line) {
  try {
    return line.trim() ? [JSON.parse(line)] : [];
  } catch {
    return [];
  }
}

// The run's log, one event per line, from the path Archon records for it.
function logOf(id, cwd) {
  const path = transcriptOf(id, cwd);
  if (!path || !existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8").split("\n").flatMap(eventOn);
}

function treeOf(path) {
  if (!path || !existsSync(path)) {
    return null;
  }
  const git = (args) => execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    return {
      lastCommitAt: git(["log", "-1", "--format=%cI"]).trim() || null,
      uncommitted: git(["status", "--porcelain"]).split("\n").filter(Boolean).length,
    };
  } catch {
    return null;
  }
}

// Archon's live runs. A queue run also carries its pick, what its log says
// its step is doing, and the state of its worktree.
export function liveOf(cwd) {
  return archonJson(["workflow", "status", "--json"], cwd).runs.map((run) => {
    const queued = run.workflow_name.endsWith("-queue");
    return {
      id: run.id,
      workflow_name: run.workflow_name,
      status: run.status,
      started_at: run.started_at,
      working_path: run.working_path,
      inputs: run.metadata?.inputs ?? {},
      pick: queued ? pickOf(run) : null,
      progress: queued ? progressOf(logOf(run.id, cwd)) : null,
      tree: queued ? treeOf(run.working_path) : null,
    };
  });
}

export function receiptOf(binding, receipts, cwd) {
  const newest = receipts.find((receipt) => receipt.sourceInstanceId === binding.name);
  if (!newest) {
    return null;
  }
  const inspect = (id) => archonJson(["trigger", "inspect", id], cwd);
  const entry = (inspect(newest.id).bindings ?? []).find((row) => row.bindingId === binding.name) ?? {};
  const status = entry.disposition?.status ?? entry.status ?? "";
  const receipt = { receivedAt: newest.receivedAt, status, blocker: entry.disposition?.blocker ?? null };
  if (status !== "rejected") {
    return receipt;
  }
  const error = entry.error ?? null;
  const held = error === CAPACITY_CONFLICT ? heldCapacity(binding, receipts, inspect) : null;
  return { ...receipt, error, resource: entry.intent?.resource ?? binding.resource, capacity: entry.intent?.capacity ?? null, held };
}

export function runRecord(id, cwd) {
  try {
    const run = archonJson(["workflow", "get", id, "--json"], cwd);
    return { status: run.status, started_at: run.started_at };
  } catch {
    return null;
  }
}
