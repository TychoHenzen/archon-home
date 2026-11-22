// The goal-sdlc owner decisions that need no model: which stage a selected
// root goes to, and when a step parks its root instead of running again.
// Every iteration of the workflow re-reads GitHub, so the run's own history
// (one entry per finished step) is the only memory between iterations.

const BY_STATUS = { Backlog: "refine", Todo: "next-ticket", "In Progress": "assess" };

function stepsOn(history, issue) {
  return history.filter((entry) => entry.issue === issue);
}

function park(issue, blocked, unblocksWhen) {
  return { action: "park", issue, blocked, unblocks_when: unblocksWhen };
}

// refine-backlog-item fixes a needs-refinement root in one pass. A root that
// still needs it after a pass in this run would be refined forever.
function refineRoot(group, history) {
  const issue = group.rootIssueNumber;
  const refined = stepsOn(history, issue).some((entry) => entry.owner === "refine" && entry.outcome === "advanced");
  if (!refined) {
    return { action: "refine", issue, reason: group.reasons.join("; ") };
  }
  return park(
    issue,
    `refined in this run and still needs refinement: ${group.reasons.join("; ")}`,
    "the issue body passes refinement; delete this comment to release it",
  );
}

// A missing step plan sends the root back to refinement once; a second one is final.
function todoRoot(issue, history) {
  const missing = stepsOn(history, issue).filter((entry) => entry.outcome === "step-plan-missing").length;
  const last = stepsOn(history, issue).at(-1);
  if (missing >= 2) {
    return park(
      issue,
      "next-ticket found a step plan missing again after refinement wrote them",
      "every task has an accepted step plan; delete this comment to release it",
    );
  }
  if (last?.outcome === "step-plan-missing") {
    return {
      action: "refine",
      issue,
      reason: "next-ticket stopped with step-plan-missing; write only the missing step plans",
    };
  }
  return { action: "next-ticket", issue, reason: "Todo" };
}

function selectedRoot({ rootIssueNumber: issue, status }, history) {
  const action = BY_STATUS[status];
  if (!action) {
    throw new Error(`select-next selected #${issue} with unknown status ${status}`);
  }
  if (action === "next-ticket") {
    return todoRoot(issue, history);
  }
  return { action, issue, reason: status };
}

export function route(selection, history) {
  const refinement = selection.groups.find((group) => group.kind === "needs-refinement");
  if (refinement) {
    return refineRoot(refinement, history);
  }
  if (selection.selected) {
    return selectedRoot(selection.selected, history);
  }
  return { action: "stop", issue: null, reason: `queue ${selection.queueState}` };
}

// A run pinned to one issue (quick-pbi) routes that root alone. Its own queue
// decision says which stage is next; select-next's ranking, and the hold it puts
// on new work while another root has an unfinished branch, are about choosing
// between roots, so they do not apply. `queue` is the classifier's groups,
// summarized, and the evidence it could not read.
export function pinnedRoute(queue, history, issue) {
  const group = queue.groups.find((candidate) => candidate.rootIssueNumber === issue);
  if (!group) {
    const unread = queue.missingEvidence.length > 0 ? `: ${queue.missingEvidence.join("; ")}` : "";
    return { action: "stop", issue, reason: `#${issue} is not a root in the queue${unread}` };
  }
  if (group.kind === "complete") {
    return { action: "stop", issue, reason: `#${issue} is complete` };
  }
  // A parked root is held too, so a pinned run ends on the step that parked it.
  if (group.kind === "hold") {
    return { action: "stop", issue, reason: `#${issue} is held: ${group.reasons.join("; ")}` };
  }
  if (group.kind === "needs-refinement") {
    return refineRoot(group, history);
  }
  return selectedRoot(group, history);
}

// The same stage advancing the same root twice in a row moved nothing the
// queue can see, so a third run would only repeat it.
function repeated(step, previous) {
  return (
    previous !== undefined &&
    step.outcome === "advanced" &&
    previous.outcome === "advanced" &&
    previous.issue === step.issue &&
    previous.owner === step.owner
  );
}

// park.mjs takes each reason as one nonblank line; a stage's prose may span several or be empty.
function oneLine(text, fallback) {
  return (
    String(text ?? "")
      .replace(/\s+/gu, " ")
      .trim() || fallback
  );
}

// `kept` is the commit that saved what the stage left uncommitted, or null.
// Leftovers park the root whatever the stage reported: the next root needs a
// clean checkout, and only a person can tell work from debris.
export function settle(step, history, kept = null) {
  if (kept) {
    const left = `${step.owner} left uncommitted paths on #${step.issue}, kept as ${kept.sha} on ${kept.branch}`;
    const reason = step.outcome === "blocked" ? `; ${oneLine(step.blocked, "")}` : "";
    return {
      park: true,
      blocked: `${left}${reason}`,
      unblocks_when: "the owner keeps or reverts that commit; delete this comment to release it",
    };
  }
  if (step.outcome === "blocked") {
    return {
      park: true,
      blocked: oneLine(step.blocked, `${step.owner} stopped on #${step.issue} without naming the blocker`),
      unblocks_when: oneLine(step.unblocks_when, "the owner clears the blocker; delete this comment to release it"),
    };
  }
  if (repeated(step, history.at(-1))) {
    return {
      park: true,
      blocked: `${step.owner} ran twice in a row on #${step.issue} without moving it to another stage`,
      unblocks_when: "the owner finds why the stage repeats; delete this comment to release it",
    };
  }
  return { park: false };
}
