// Reading Archon's own --json replies, which every archon-* script that asks
// Archon about runs, projects or workflows shares.
import { replyLine } from "./backlog.mjs";

// Archon's --json mode reports a failed command as {"ok": false, "error"},
// with exit 1 for an unknown run but exit 0 for a bad --limit, so the exit
// code alone does not say whether the call worked. Its run listing also
// refuses a working folder that is not a git repository, even with --all;
// the workflows that list runs start in a checkout, which is one.
//
// A refusal throws an error whose `archonError` is Archon's own error text,
// such as "not_found" for a run it has no record of, so a caller can tell
// "Archon says no such run" from "Archon could not be read".
export function archonJson(run, args) {
  const reply = run("archon", args);
  const fail = (problem, archonError = null) => {
    const error = new Error(`archon ${args.slice(0, 2).join(" ")} failed: ${problem}`);
    error.archonError = archonError;
    throw error;
  };
  let parsed;
  try {
    parsed = JSON.parse(reply.stdout);
  } catch {
    return fail(reply.status === 0 ? "its output was not JSON" : replyLine(reply));
  }
  if (parsed?.ok === false) {
    const problem = String(parsed.error ?? "ok: false");
    return fail(problem, problem);
  }
  return reply.status === 0 ? parsed : fail(replyLine(reply));
}
