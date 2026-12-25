// A worker run that steps aside (#267): its checkout found the issue's branch
// held by another live run of the same issue. The checkout records that in the
// run's pbi folder and ends without failing. The next route of the run reads
// the record and stops, so the run's close leaves the issue as it is, and
// settle records no step, so no stop is counted on the issue.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { issueOf, readJson, writeJson } from "./pbi-io.mjs";

export const ASIDE_FILE = "aside.json";

// What the run's report says: who holds the branch, and that this run did
// nothing to it or to the issue.
export function asideReason({ issue, branch, run }) {
  const held = `#${issue}'s branch ${branch} is checked out by another live run of #${issue}, run ${run}`;
  return `${held}, so this run stepped aside and changed nothing; that run keeps the branch and the issue`;
}

export function recordAside(dir, { issue, branch, run, worktree }) {
  mkdirSync(dir, { recursive: true });
  const reason = asideReason({ issue, branch, run });
  writeJson(join(dir, ASIDE_FILE), { issue, branch, run, worktree, reason });
  return reason;
}

// The route of a run that stepped aside for its issue: it stops, and close
// leaves the issue as it is. Null for a run that did not.
export function asideRoute({ dir, issue, queue }) {
  const aside = asideOf(dir, issueOf(issue));
  return aside ? { action: "stop", issue: aside.issue, reason: aside.reason, at: queue } : null;
}

// The settled record of a step that stepped aside, in settle's own shape, or
// null for a step that did not. It writes nothing but that record, which act reads.
export function settleAside({ step: stepFile, history }) {
  const dir = dirname(history);
  const { pick } = readJson(stepFile);
  if (!asideOf(dir, pick.issue)) {
    return null;
  }
  const step = { issue: pick.issue, owner: pick.owner, outcome: "aside" };
  const out = JSON.stringify({ decision: "none", step, parked: false, published: "" });
  writeFileSync(join(dir, "settled.json"), out);
  return { out, code: 0 };
}

// The record of issue `issue` in `dir`, or null when this run never stepped
// aside for it.
export function asideOf(dir, issue) {
  const file = join(dir, ASIDE_FILE);
  if (!existsSync(file)) {
    return null;
  }
  const aside = readJson(file);
  return aside.issue === issue ? aside : null;
}
