// Turns the results of one iteration's stage nodes into the one step the run
// records. The workflow's join node passes every stage's structured output,
// null for each stage that did not run.

const SINGLE_STAGE = {
  refine: "refine",
  "submit-draft-pr": "submit",
  "review-pr": "review",
  "fix-pr-review": "fix",
  "complete-pr": "complete",
  "conflict-triage": "triage",
  "repair-check": "repair",
};

function blocked(blocked, unblocksWhen) {
  return { outcome: "blocked", blocked, unblocks_when: unblocksWhen };
}

function nextTicket(raw) {
  if (raw.start === null) {
    return null;
  }
  if (raw.start.outcome !== "ready") {
    return raw.start;
  }
  if (raw.tasks?.state === "plan-defect") {
    return { outcome: "plan-defect", blocked: raw.tasks.blocked, summary: raw.tasks.blocked };
  }
  if (raw.tasks?.state === "blocked") {
    return blocked(
      raw.tasks.blocked,
      "the task's step plan is corrected or the owner takes it; delete this comment to release it",
    );
  }
  return raw.finish;
}

function resultOf(raw) {
  const { owner } = raw.pick;
  if (owner === "park" || owner === "blocked") {
    return blocked(raw.pick.blocked, raw.pick.unblocks_when);
  }
  if (owner === "next-ticket") {
    return nextTicket(raw);
  }
  const node = SINGLE_STAGE[owner];
  if (!node) {
    throw new Error(`no stage owns ${owner}`);
  }
  return raw[node];
}

export function stepOf(raw) {
  const { owner, issue } = raw.pick;
  const result = resultOf(raw);
  const outcome =
    result ??
    blocked(
      `${owner} ended without a result`,
      "the run's log is read and the stage fixed; delete this comment to release it",
    );
  return {
    issue,
    owner,
    outcome: outcome.outcome,
    blocked: outcome.blocked ?? "",
    unblocks_when: outcome.unblocks_when ?? "",
    summary: outcome.summary ?? "",
  };
}
