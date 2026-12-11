// A stand-in archon.db with the tables and columns the contrastive mode
// reads.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";

const SCHEMA = [
  "create table remote_agent_codebases (id text primary key, " +
    "name text not null)",
  "create table remote_agent_workflow_runs (id text primary key, " +
    "workflow_name text not null, codebase_id text, " +
    "metadata text default '{}')",
  "create table remote_agent_workflow_events (id text primary key, " +
    "workflow_run_id text not null, event_order integer, " +
    "event_type text not null, step_name text, " +
    "data text default '{}', created_at text)",
];
const CODEBASE = "insert into remote_agent_codebases values ('cb1', 'o/r')";
const RUN = "insert into remote_agent_workflow_runs values (?, ?, 'cb1', ?)";
const EVENT =
  "insert into remote_agent_workflow_events " +
  "values (?, ?, ?, 'node_completed', ?, ?, ?)";

// Filled from { runs: [{ id, workflow, inputs }], events: [...] }.
export function archonDb(t, { runs, events }) {
  const path = join(scratch(t, "contrast-"), "archon.db");
  const db = new DatabaseSync(path);
  for (const statement of SCHEMA) {
    db.exec(statement);
  }
  db.prepare(CODEBASE).run();
  for (const run of runs) {
    const metadata = JSON.stringify({ inputs: run.inputs ?? {} });
    db.prepare(RUN).run(run.id, run.workflow, metadata);
  }
  events.forEach((event, i) => {
    const data = JSON.stringify(event.data);
    db.prepare(EVENT)
      .run(`e${i + 1}`, event.run, i + 1, event.step, data, event.at);
  });
  db.close();
  return path;
}
