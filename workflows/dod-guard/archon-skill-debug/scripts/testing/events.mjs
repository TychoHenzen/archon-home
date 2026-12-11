// The node_completed events Archon records for a pbi queue's pick and for
// one completion of a stage's agent node.

export const loop = (...passes) =>
  passes.map(([groupId, iteration]) => ({ groupId, iteration }));

// A pick in the first pass of the queue's roots loop, naming the issue it
// took, as the pbi queues' picks do.
export function pick(run, at, issue) {
  const output = JSON.stringify({ state: "picked", issue });
  const node = { id: "pick", kind: "exec" };
  const invocation = { loopPath: loop(["roots", 1]) };
  return {
    run,
    step: "roots.pick",
    at,
    data: { node, invocation, node_output: output },
  };
}

const COMPOSED_STEP = "roots.steps.root__refine-spec";
const COMPOSED = {
  id: "root__refine-spec",
  kind: "agent",
  composed: { nodeId: "refine-spec", workflow: "pbi-step" },
};
const SPEND = {
  type: "agent",
  provider: "claude",
  effort: "high",
  cost_usd: 0.8278413,
  tokens: {
    input: 799589,
    output: 12310,
    cacheRead: 734232,
    cacheWrite: 54251,
  },
  num_turns: 19,
};

// One completion of the stage's agent node, shaped as Archon records it:
// composed into a queue's pbi-step, or a node of its own workflow.
export function stage(run, at, options) {
  const { session, outcome, loopPath = [] } = options;
  const { step = COMPOSED_STEP, composed = true } = options;
  const own = { id: step.split(".").pop(), kind: "agent" };
  const declared = { outcome, summary: `${session} ${outcome}` };
  const startedAt = `${at.replace(" ", "T")}.000Z`;
  const checkoutStart = { commit: "c0ffee" };
  const data = {
    ...SPEND,
    node: composed ? COMPOSED : own,
    invocation: { startedAt, loopPath, checkoutStart },
    model_usage: { requested: "opus", resolved: `model-of-${session}` },
    node_output: JSON.stringify(declared),
    structured_output: declared,
    session_id: session,
  };
  return { run, step, at, data };
}
