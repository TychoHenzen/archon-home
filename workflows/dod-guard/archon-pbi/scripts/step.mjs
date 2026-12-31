// Turns the results of one iteration's stage nodes into the one step the run
// records. The workflow's join node passes every stage's structured output,
// null for each stage that did not run.

import { openingStageName } from "./route.mjs";

const SINGLE_STAGE = {
  "submit-draft-pr": "submit",
  "review-pr": "review",
  "fix-pr-review": "fix",
  "conflict-triage": "triage",
  "repair-check": "repair",
};

function blocked(blocked, unblocksWhen) {
  return { outcome: "blocked", blocked, unblocks_when: unblocksWhen };
}

// The render gate (render.mjs) after a spec build pushed its branch: start,
// which skips a root the gate does not apply to, the show session, and the
// finish that judges the frames, then the draft pull request. A build that
// pushed but whose gate left no result counts as ended without one, so a
// failed gate never lets the build through.
function rendered(raw) {
  const { renderStart: start, show, renderFinish: finish } = raw;
  if (!start) {
    return null;
  }
  if (start.outcome === "skip") {
    return raw.buildSubmit ?? null;
  }
  if (start.outcome !== "ready") {
    return start;
  }
  if (show?.outcome !== "advanced") {
    return show ?? null;
  }
  if (finish?.outcome !== "ready") {
    return finish ?? null;
  }
  return raw.buildSubmit ?? null;
}

// A spec root's build (tdd.mjs): start, the example loop of tester,
// implementer and refactorer turns, the final push check, the render gate,
// then the draft pull request on the ordinary path.
function testFirst(raw) {
  const { tddStart: start, tddState: state, tddFinish: finish } = raw;
  if (start.outcome !== "ready") {
    return start;
  }
  if (state === null) {
    return null;
  }
  if (state.state === "blocked") {
    return {
      ...blocked(
        state.blocked,
        "Someone corrects the example on the issue, or the code it needs, then sends the root back to implementation.",
      ),
      summary: start.summary,
    };
  }
  if (finish?.outcome !== "ready") {
    return finish ?? null;
  }
  return rendered(raw);
}

// A spec root's plain build (plain-cli.mjs): start, the one implement
// session, the push check, the render gate, then the draft pull request on
// the ordinary path.
function plain(raw) {
  const { plainStart: start, implement, plainFinish: finish } = raw;
  if (start.outcome !== "ready") {
    return start;
  }
  if (implement?.outcome !== "advanced") {
    return implement ?? null;
  }
  if (finish?.outcome !== "ready") {
    return finish ?? null;
  }
  return rendered(raw);
}

function nextTicket(raw) {
  if (raw.tddStart) {
    return testFirst(raw);
  }
  if (raw.plainStart) {
    return plain(raw);
  }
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
      "Someone corrects that task's step plan on the issue or implements the task by hand.",
    );
  }
  return raw.finish;
}

// complete-pr runs complete.mjs first, and the session only for a ticket the
// script hands on (route "session"), so the session's result wins when it ran.
function completePr(raw) {
  if (raw.complete) {
    return raw.complete;
  }
  return raw.merge?.route === "merged" ? raw.merge : null;
}

// The plan path refines with refine-backlog-item. The spec path (spec.mjs)
// runs refine-spec, then the gate node, and a spec that advanced counts as
// advanced only once that node asked the owner its questions, moved it to
// Todo (a spec with no open question goes straight to Todo), found that
// refine-spec split an epic, or found it linked behind work the build queue
// cannot take next, which then holds it (questions.mjs specGate "waits").
function refineStage(raw) {
  if (raw.refine) {
    return raw.refine;
  }
  const spec = raw.spec ?? null;
  if (spec?.outcome !== "advanced") {
    return spec;
  }
  const gate = raw.gate ?? null;
  if (gate === null) {
    return blocked(
      `refine-spec wrote #${raw.pick.issue}'s spec, but the step that asks the owner's questions ended without a result.`,
      "Someone reads the run's log to see why the step that asks the owner's questions failed, and fixes that.",
    );
  }
  if (gate.state === "blocked") {
    return { ...blocked(gate.blocked, "Someone fixes what stopped the step that asks the owner's questions."), summary: spec.summary };
  }
  return spec;
}

function resultOf(raw) {
  const { owner } = raw.pick;
  if (owner === "park" || owner === "blocked") {
    return blocked(raw.pick.blocked, raw.pick.unblocks_when);
  }
  if (owner === "refine") {
    return refineStage(raw);
  }
  if (owner === "next-ticket") {
    return nextTicket(raw);
  }
  if (owner === "complete-pr") {
    return completePr(raw);
  }
  const node = SINGLE_STAGE[owner];
  if (!node) {
    throw new Error(`no stage owns ${owner}`);
  }
  return raw[node];
}

function findingContext(pick) {
  return pick.owner === "fix-pr-review" && pick.finding_ids
    ? { pull_request: pick.pull_request, finding_ids: pick.finding_ids } : {};
}

export function stepOf(raw, failed = null) {
  const { owner, issue } = raw.pick;
  const failedRefine =
    owner === "refine" && raw.spec === null && failed?.node === "root__refine-spec"
      ? blocked(`refine-spec failed: ${failed.error}`, "Someone fixes the refinement failure and retries the issue.")
      : null;
  const result = failedRefine ?? resultOf(raw);
  const outcome =
    result ??
    blocked(
      `${openingStageName(owner)} on #${issue} ended without reporting a result, so the workflow cannot tell what it did.`,
      "Someone reads the run's log to see why the stage ended early, and fixes that.",
    );
  // `question` is what the stage would ask a person; the resolver answers it
  // first, and the owner hears it only when the resolver cannot. `note` is
  // the direction the stage was given.
  return {
    issue,
    owner,
    outcome: outcome.outcome,
    blocked: outcome.blocked ?? "",
    unblocks_when: outcome.unblocks_when ?? "",
    summary: outcome.summary ?? "",
    question: outcome.question ?? "",
    note: raw.pick.note ?? "",
    ...(raw.pick.head_sha ? { pull_request: raw.pick.pull_request, head_sha: raw.pick.head_sha } : {}),
    ...findingContext(raw.pick),
  };
}
