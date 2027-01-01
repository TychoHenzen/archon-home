import { nextTicket } from "./step-build-paths.mjs";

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

function completePr(raw) {
  if (raw.complete) return raw.complete;
  return raw.merge?.route === "merged" ? raw.merge : null;
}

function refineStage(raw) {
  if (raw.refine) return raw.refine;
  const spec = raw.spec ?? null;
  if (spec?.outcome !== "advanced") return spec;
  const gate = raw.gate ?? null;
  if (gate === null) {
    return blocked(
      `refine-spec wrote #${raw.pick.issue}'s spec, but the step that asks the owner's ` +
        "questions ended without a result.",
      "Someone reads the run's log to see why the step that asks the owner's questions failed, and fixes that.",
    );
  }
  if (gate.state === "blocked") {
    return {
      ...blocked(
        gate.blocked,
        "Someone fixes what stopped the step that asks the owner's " +
          "questions.",
      ),
      summary: spec.summary,
    };
  }
  return spec;
}

const OWNER_RESULT = {
  park: (raw) => blocked(raw.pick.blocked, raw.pick.unblocks_when),
  blocked: (raw) => blocked(raw.pick.blocked, raw.pick.unblocks_when),
  refine: refineStage,
  "next-ticket": nextTicket,
  "complete-pr": completePr,
};

export function resultOf(raw) {
  const { owner } = raw.pick;
  const selected = OWNER_RESULT[owner];
  if (selected) return selected(raw);
  const node = SINGLE_STAGE[owner];
  if (!node) throw new Error(`no stage owns ${owner}`);
  return raw[node];
}
