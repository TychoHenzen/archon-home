// What a closure snapshot's GitHub requests cost. closure-run.mjs takes the
// snapshot and counts each read through here.
import { countRequests } from "../../archon-shared/scripts/gh-tally.mjs";

// What a closure snapshot's GitHub requests cost, from its report's
// `requests`: GitHub charges the conditional reads it answered in full and
// the GraphQL reads passed through, and not a 304 Not Modified. A report
// that does not say counts nothing.
export function snapshotCost(report) {
  try {
    const { requests = {} } = JSON.parse(report);
    const { charged = 0, notModified = 0, passedThrough = 0 } = requests;
    return { charged: charged + passedThrough, free: notModified };
  } catch {
    return { charged: 0, free: 0 };
  }
}

// Takes a snapshot and counts its cost (gh-tally.mjs). One that fails
// reports no cost, though it may have read for minutes, so the tally marks
// it uncounted and the daily review says the reads are short. `run` takes the
// closure arguments and returns the report, which goes to the run's log, not
// to the node's output.
export function countedSnapshot(args, run) {
  let report = "";
  try {
    report = run(args);
  } catch (error) {
    countRequests({ uncounted: 1 });
    throw error;
  }
  process.stderr.write(report);
  countRequests(snapshotCost(report));
}
