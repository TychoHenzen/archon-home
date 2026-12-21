// The directions that wait on an issue (pending.mjs), and which stage reads
// which. A direction is marked used only by a stage that read it (#157): one
// that read none leaves it waiting for the next step that reads it.
//
// Each direction is its key in a pick, the flag that names it in a script
// node, and how a reason names it: three are comments, and the resolver's
// send-back is a numbered entry of the run's reroutes (#191). Only a merge
// is handed the send-back's flag. Assess is not, since it follows the
// send-back's choice of stage itself (assess-rules.mjs followReroute).
export const DIRECTIONS = [
  { key: "answer", flag: "answer", what: "answer", where: "comment" },
  { key: "follow_up", flag: "follow-up", what: "follow-up", where: "comment" },
  { key: "retry_note", flag: "retry-note", what: "retry note", where: "comment" },
  { key: "rerouted", flag: "rerouted", what: "direction", where: "send-back" },
];

// A review's planner reads the reason in a retry note, so a retried review
// still knows why it was held (README, "Trying again"). It reads neither the
// owner's answer nor the resolver's follow-up: the questions it plans go to
// the review's judges, who must not see an owner's conclusion.
const READS = { "review-pr": new Set(["retry_note"]) };

// Whether the stage `owner` reads the direction `key`. A stage not named above
// reads them all, and so does a pick that names no stage.
export function reads(owner, key) {
  return READS[owner]?.has(key) ?? true;
}

// The reason a step with a direction waiting needs a session, or "" when
// `inputs` (the flags of a script node, each a comment id or 0) name none.
// A scripted pick of the next stage or a scripted merge reads no comment, so
// the step goes to the session that does.
export function waitingDirection(inputs) {
  const found = DIRECTIONS.find(({ flag }) => Number(inputs[flag] ?? 0) > 0);
  return found ? `the ${found.what} in ${found.where} ${inputs[found.flag]} directs this step` : "";
}
