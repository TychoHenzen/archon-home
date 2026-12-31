// Prepare lens briefs and save exactly the answers their typed reply owns.
import { at, readJson, readStage, writeJson } from "./review-io.mjs";
import { LENSES, lensBrief, oneLine, reviewer, stagesBefore } from "./review-steps.mjs";

export const answersFile = (dir, lens) => at(dir, `answers-${lens}.json`);
function normalizeAnswers(slots, entries) {
  const remaining = new Map(slots.flatMap(({ slot, questions }) =>
    (questions ?? []).map(({ id }) => [id, slot])));
  const answers = entries.map(({ id, status, path, line, fact, searched }) => {
    const slot = remaining.get(id);
    if (!remaining.delete(id)) throw new Error(`Unknown or duplicate question ${id}`);
    return status === "answered" ? { id, slot, status, path, line, fact } : { id, slot, status, searched };
  });
  if (remaining.size) throw new Error(`Missing answers for ${[...remaining.keys()].join(", ")}`);
  return answers;
}

function readResult(raw, lens) {
  const result = JSON.parse(raw);
  if (result?.reviewer !== reviewer(lens)) throw new Error(`Expected reviewer ${reviewer(lens)}`);
  return result;
}

export function saveJudge({ dir, lens }, reply) {
  if (!LENSES.includes(lens)) throw new Error("Unknown review lens");
  const file = at(dir, `judge-${lens}.json`);
  try {
    if (reply.outcome !== "written") throw new Error(reply.summary || "Review blocked");
    const { slots } = readJson(at(dir, `brief-${lens}.json`));
    const answers = normalizeAnswers(slots, reply.answers);
    const result = readResult(reply.result, lens);
    writeJson(answersFile(dir, lens), answers);
    writeJson(file, result);
  } catch (error) {
    writeJson(file, { problem: oneLine(error.message) });
  }
  return "";
}

export const stopped = (dir, name) => stagesBefore(name).some((before) => readStage(dir, before)?.state !== "ready");

// review-pr "Judge": the first round runs every lens on its own brief; the
// second reruns only the lenses whose answers or result were refused.
export function judgePlan({ dir }) {
  const skip = Object.fromEntries(LENSES.map((lens) => [lens, "skip"]));
  const judge = readStage(dir, "judge");
  if (stopped(dir, "judge")) {
    return JSON.stringify({ ...skip, state: "halt" });
  }
  if (judge?.state === "redo") {
    return JSON.stringify({ ...skip, ...Object.fromEntries(judge.redo.map((lens) => [lens, "run"])), state: "run" });
  }
  const plan = readJson(at(dir, "plan.json"));
  const gitFacts = readJson(at(dir, "brief.json")).gitFacts?.path ?? "";
  for (const lens of LENSES) {
    const brief = { answers: answersFile(dir, lens), gitFacts, slots: lensBrief(plan, lens) };
    writeJson(at(dir, `brief-${lens}.json`), brief);
  }
  return JSON.stringify({ ...Object.fromEntries(LENSES.map((lens) => [lens, "run"])), state: "run" });
}
