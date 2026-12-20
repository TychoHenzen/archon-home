// What a queue's work node prints. Every queue declares `run` a required string
// in the node's output_format, and a start Archon refused has no run, so it
// prints "".
export function workOutput(started, issue) {
  const reason = started.reason ?? `worker run ${started.run} builds #${issue} in a worktree of its own`;
  return JSON.stringify({ outcome: started.outcome, issue, run: started.run ?? "", reason });
}
