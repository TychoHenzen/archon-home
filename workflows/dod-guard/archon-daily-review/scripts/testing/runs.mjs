// Runs as Archon's run listing shows them, for the daily review's tests. The
// listing names a run's project by id only; it has no codebase_name or
// repository field.

let serial = 0;
export function run({
  id: suppliedId,
  workflow = "pbi-build-queue",
  status = "completed",
  binding = "b-build",
  project = "p-or",
  at = "2026-11-24T10:00:00Z",
  minutes = 10,
  nodes = [],
  inputs = {},
} = {}) {
  serial += 1;
  const id = suppliedId ?? `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
  const ended = status === "completed" || status === "failed";
  const end = () => new Date(Date.parse(at) + minutes * 60_000).toISOString();
  const start = binding ? { bindingId: binding } : undefined;
  return {
    id,
    workflow_name: workflow,
    status,
    codebase_id: project,
    started_at: at,
    completed_at: ended ? end() : null,
    working_path: null,
    metadata: { resource_start: start, inputs },
    nodes,
  };
}

export const node = (nodeId, extra = {}) => ({
  nodeId,
  state: "completed",
  durationMs: 1000,
  outputPreview: "",
  ...extra,
});
