// Runs the repository's gates on the implementer's change and, when they fail,
// records the saved expected-output files again from the new code.
import { changedPaths } from "./checkout.mjs";
import { tail } from "./tdd-checks.mjs";
import { gatesFail } from "./tdd-gates.mjs";
import { pathsOutside, pathsUnder, recordedNote, recordedVerdict } from "./tdd-record.mjs";

// Runs the profile's `record` and returns the paths that it alone changed, or
// why it failed.
function recordFresh({ repo, profile, run }) {
  // Read after the gates, which format first and so may rewrite files the
  // implementer never touched: only what the record itself changes is its.
  const before = new Set(changedPaths(repo));
  const result = run(repo, profile.record, profile.limit);
  if (!result.ok) {
    const [program, args] = profile.record;
    const command = `${program} ${args.join(" ")}`;
    const why = `because ${command} failed: ${tail(result.output, 600)}`;
    return { error: `The build could not record the saved files again from the new code, ${why}` };
  }
  return { fresh: changedPaths(repo).filter((path) => !before.has(path)) };
}

function keptRecord({ repo, profile, state, failed, run }, { fresh, words }) {
  const recorded = pathsUnder(fresh, profile.saved);
  if (recorded.length === 0) {
    return { failed };
  }
  const stray = pathsOutside(fresh, profile.saved);
  const refused = recordedVerdict({ recorded, stray, words, issue: state.issue, failed });
  if (refused) {
    return { failed: refused.detail };
  }
  const again = gatesFail(repo, profile, run);
  if (again) {
    return { failed: `with ${recorded.join(", ")} recorded again from the new code, ${again}` };
  }
  return { recorded, note: recordedNote({ recorded, words, issue: state.issue }) };
}

const wordsFor = (state, turn) => state.examples.find(({ id }) => id === turn.id).rerecord ?? "";

// The gates failed on the implementer's change. A change can rightly alter
// what a saved expected-output file holds, and no session may write one, so
// the build records the saved files again from the new code (the profile's
// `record`). What that changes stays only when the tester named words of the
// issue that call for it, and only once every gate passes again with it
// (owner, 2026-12-11, archon-home #90). Returns { failed }, why the turn
// still fails, or { recorded, note } for the commit. A record that changed
// no saved file leaves the gate's failure as it was. A record that failed
// is news only when the tester named words, so the build meant to keep it.
function recordAgain(args) {
  const { profile, state, turn, failed } = args;
  if (!profile.record || !profile.saved) {
    return { failed };
  }
  const words = wordsFor(state, turn);
  const { fresh, error } = recordFresh(args);
  if (error) {
    return { failed: words ? `${failed}\n${error}` : failed };
  }
  return keptRecord(args, { fresh, words });
}

// {} when every gate passes, else recordAgain's answer for the gate's failure.
export function afterGates(args) {
  const failed = gatesFail(args.repo, args.profile, args.run);
  return failed ? recordAgain({ ...args, failed }) : {};
}
