// The runs of one stage that Archon's run database (archon.db) records, and
// the newest clean run and newest rework run among them. A run here is one
// completion of the stage's agent node. Its node_completed event carries the
// model, cost, tokens and turns, and names the session whose transcript shows
// what the run did. The database is opened read-only, and nothing here starts
// a run.
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const ARCHON_DB = join(homedir(), ".archon", "archon.db");

// The completions whose step name ends in the stage: a top-level node
// ("refine-spec"), one inside a loop ("roots.refine-spec") or one an include
// prefixed ("roots.steps.root__refine-spec"). LIKE only narrows; stageMatches
// decides.
const COMPLETIONS = `
  select e.id as id, e.workflow_run_id as runId, e.event_order as eventOrder, e.created_at as completedAt,
         r.workflow_name as workflow, r.metadata as metadata, coalesce(c.name, r.codebase_id, '') as repository
  from remote_agent_workflow_events e
  join remote_agent_workflow_runs r on r.id = e.workflow_run_id
  left join remote_agent_codebases c on c.id = r.codebase_id
  where e.event_type = 'node_completed'
    and (e.step_name = :stage or e.step_name like :nested escape '!' or e.step_name like :included escape '!')`;
const DATA = "select data from remote_agent_workflow_events where id = ?";
const PASSES = `
  select created_at as completedAt, event_order as eventOrder,
         json_extract(data, '$.invocation.loopPath') as loopPath,
         json_extract(data, '$.node_output') as output,
         json_extract(data, '$.structured_output') as structured
  from remote_agent_workflow_events
  where workflow_run_id = ? and event_type = 'node_completed'`;

function parsed(text) {
  try {
    return typeof text === "string" ? JSON.parse(text) : (text ?? null);
  } catch {
    return null;
  }
}

const positive = (value) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);

// The node id Archon records for a completion. Composed events name it as
// node.composed.nodeId; older ones only as node.id with the include's
// "<prefix>__" in front.
export function stageMatches(data, stage) {
  const id = String(data?.node?.id ?? "");
  const own = data?.node?.composed?.nodeId ?? id.split("__").pop();
  return own === stage || id === stage;
}

function earlier(left, right) {
  if (left.completedAt !== right.completedAt) {
    return left.completedAt < right.completedAt;
  }
  return (left.eventOrder ?? 0) < (right.eventOrder ?? 0);
}

const inPass = (outer, inner) =>
  outer.length <= inner.length &&
  outer.every((step, i) => step.groupId === inner[i].groupId && step.iteration === inner[i].iteration);

// ASSUMPTION: the issue a stage worked on is its run's issue input, or else
// the issue the latest earlier node of its own loop pass reported, as the pbi
// queues' pick and route nodes do. A run whose issue neither names is left
// out, since nothing can say whether the stage ran again on it.
function issueOf(db, cache, row, data) {
  const input = positive(parsed(row.metadata)?.inputs?.issue);
  if (input) {
    return input;
  }
  if (!cache.has(row.runId)) {
    cache.set(row.runId, db.prepare(PASSES).all(row.runId));
  }
  const loop = data.invocation?.loopPath ?? [];
  const before = cache
    .get(row.runId)
    .filter((pass) => earlier(pass, row) && inPass(parsed(pass.loopPath) ?? [], loop))
    .sort((left, right) => (earlier(left, right) ? 1 : -1));
  for (const pass of before) {
    const issue = positive((parsed(pass.output) ?? parsed(pass.structured))?.issue);
    if (issue) {
      return issue;
    }
  }
  return null;
}

// Model, cost, tokens and turns as the event records them, under the flat
// names Archon writes and, failing those, under its spend block.
function spendOf(data) {
  return {
    model: data.model_usage?.resolved ?? data.binding?.model?.resolved?.value ?? data.model ?? null,
    effort: data.effort ?? data.binding?.effort ?? null,
    costUsd: data.cost_usd ?? data.spend?.costUsd?.value ?? null,
    tokens: data.tokens ?? data.spend?.tokens?.value ?? null,
    turns: data.num_turns ?? data.spend?.numTurns?.value ?? null,
  };
}

function runOf(row, data, issue) {
  const metadata = parsed(row.metadata) ?? {};
  const declared = data.structured_output ?? parsed(data.node_output) ?? {};
  return {
    issue,
    repository: row.repository,
    workflow: row.workflow,
    runId: row.runId,
    node: String(data.node?.id ?? ""),
    startedAt: data.invocation?.startedAt ?? data.timing?.startedAt ?? null,
    completedAt: row.completedAt,
    eventOrder: row.eventOrder,
    session: String(data.session_id ?? ""),
    provider: data.provider ?? data.binding?.provider ?? null,
    ...spendOf(data),
    outcome: typeof declared.outcome === "string" ? declared.outcome : "",
    declared,
    definitions: metadata.workflow_source?.definitions?.commit ?? null,
    checkout: data.invocation?.checkoutStart?.commit ?? null,
  };
}

const likeEscaped = (text) => text.replace(/[!%_]/g, "!$&");

// Every agent run of the stage with a session and a known issue, oldest first.
export function stageRuns({ db = ARCHON_DB, stage }) {
  const database = new DatabaseSync(db, { readOnly: true });
  try {
    const rows = database.prepare(COMPLETIONS).all({
      stage,
      nested: `%.${likeEscaped(stage)}`,
      included: `%!_!_${likeEscaped(stage)}`,
    });
    const data = database.prepare(DATA);
    const cache = new Map();
    const runs = [];
    for (const row of rows) {
      const event = parsed(data.get(row.id)?.data) ?? {};
      const agent = event.type === "agent" || event.node?.kind === "agent";
      if (!agent || !event.session_id || !stageMatches(event, stage)) {
        continue;
      }
      const issue = issueOf(database, cache, row, event);
      if (issue) {
        runs.push(runOf(row, event, issue));
      }
    }
    return runs.sort((left, right) => (earlier(left, right) ? -1 : 1));
  } finally {
    database.close();
  }
}

// Design decision 1 of #78: a clean run declared advanced and the stage never
// ran again on its issue; a rework run is one after which the stage ran again
// on the same issue. Each comes back newest first.
export function classify(runs) {
  const byIssue = new Map();
  for (const run of runs) {
    const key = `${run.repository}#${run.issue}`;
    byIssue.set(key, [...(byIssue.get(key) ?? []), run]);
  }
  const clean = [];
  const rework = [];
  for (const group of byIssue.values()) {
    group.forEach((run, i) => {
      if (i < group.length - 1) {
        rework.push({ ...run, kind: "rework", ranAgainAt: group[i + 1].completedAt });
      } else if (run.outcome === "advanced") {
        clean.push({ ...run, kind: "clean" });
      }
    });
  }
  const newestFirst = (left, right) => (earlier(left, right) ? 1 : -1);
  return { clean: clean.sort(newestFirst), rework: rework.sort(newestFirst) };
}

const KINDS = {
  clean: "clean run (one that declared advanced and never ran again on its issue)",
  rework: "rework run (one after which the stage ran again on the same issue)",
};

// Both kinds of run, or an error naming each kind the stage lacks.
export function candidates(runs, stage) {
  const kinds = classify(runs);
  const missing = Object.keys(KINDS).filter((kind) => kinds[kind].length === 0);
  if (missing.length > 0) {
    const counted = `archon.db records ${runs.length} run${runs.length === 1 ? "" : "s"} of it with a known issue`;
    throw new Error(
      `stage ${stage} has no ${missing.map((kind) => KINDS[kind]).join(" and no ")} to compare against; ${counted}`,
    );
  }
  return kinds;
}
