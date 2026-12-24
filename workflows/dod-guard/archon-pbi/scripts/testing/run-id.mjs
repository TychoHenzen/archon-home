// A test that runs as a node of the run `id`: Archon gives every node of a run
// its id as WORKFLOW_ID, and the variable goes back when the test ends.
import process from "node:process";

export function runIdAs(t, id) {
  const previous = process.env.WORKFLOW_ID;
  process.env.WORKFLOW_ID = id;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.WORKFLOW_ID;
      return;
    }
    process.env.WORKFLOW_ID = previous;
  });
}
