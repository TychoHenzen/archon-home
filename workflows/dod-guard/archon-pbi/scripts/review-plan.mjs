// Review plan rounds: save a complete plan, validate every slot and scanner list,
// and retain a refused plan for its next correction before any judge runs.
import { existsSync, renameSync, rmSync } from "node:fs";
import { at, findings, headOf, inputs, readJson, readStage, stage, step, writeJson } from "./review-io.mjs";
import { parsePayload } from "./review-plan-payload.mjs";
import { discardUidCompanions } from "./review-plan-companions.mjs";
import { alignScannerQuestions, settleScanner } from "./review-scanner.mjs";
import { oneLine, stagesBefore } from "./review-steps.mjs";

// Two corrections avoid parking roots over one malformed planner reply.
export const PLAN_ROUNDS = 3;

// The plan the last round returned and check-plan refused, kept for the
// planner of the next round to correct (review.mjs reviewScope).
export const REFUSED_PLAN = "plan-refused.json";

const stopped = (dir) => stagesBefore("plan").some((before) => readStage(dir, before)?.state !== "ready");

export function planRound({ dir }) {
  const planned = readStage(dir, "plan");
  const run = !stopped(dir) && (planned === null || planned.state === "redo");
  return JSON.stringify({ state: run ? "run" : "halt", correction: run ? (planned?.problem ?? "") : "" });
}

// Accept a raw array, a single-array wrapper, or the twice-encoded payload.
export function planOf(text) {
  const parsed = parsePayload(text);
  const value = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
  if (Array.isArray(value) || value === null || typeof value !== "object") {
    return value;
  }
  const lists = Object.values(value).filter(Array.isArray);
  return lists.length === 1 ? lists[0] : value;
}

function planIn(reply) {
  const written = reply?.outcome === "written" && typeof reply.payload === "string" && reply.payload.trim() !== "";
  if (!written) {
    throw new Error(`the planner returned no plan: ${oneLine(reply?.summary ?? "") || "it gave no reason"}`);
  }
  try {
    return planOf(reply.payload);
  } catch (error) {
    throw new Error(`the planner's payload is not JSON: ${oneLine(error.message)}`);
  }
}

// The reply's plan with each scanner check on its file's slot and listing
// all of that file's violations, and on the last round with every scanner
// list cut down to what check-plan accepts. Saved as plan.json, then checked.
function checked(dir, reply, last) {
  const violations = readJson(at(dir, "violations.json"));
  const plan = planIn(reply);
  const repairs = last ? discardUidCompanions(plan, readJson(at(dir, "slots.json"))) : [];
  repairs.push(...alignScannerQuestions(plan, violations));
  if (last) {
    repairs.push(...settleScanner(plan, violations));
  }
  writeJson(at(dir, "plan.json"), plan);
  const lists = [`--slots=${at(dir, "slots.json")}`, `--violations=${at(dir, "violations.json")}`];
  findings(["check-plan", inputs(dir).plan, ...lists]);
  return repairs;
}

// Refusals retain their rows for another planner; the last refusal stops review.
// A valid plan is batched once and review limits remain enforced.
export function savePlan({ dir }, reply) {
  return step(dir, "plan", () => {
    const planned = readStage(dir, "plan");
    if (planned !== null && planned.state !== "redo") {
      return JSON.stringify({ state: "halt" });
    }
    const round = (planned?.round ?? 0) + 1;
    const file = at(dir, "plan.json");
    rmSync(at(dir, REFUSED_PLAN), { force: true });
    rmSync(file, { force: true });
    let repairs;
    try {
      repairs = checked(dir, reply, round >= PLAN_ROUNDS);
    } catch (error) {
      const problem = oneLine(error.message);
      if (round >= PLAN_ROUNDS) {
        throw new Error(`the plan was refused ${round} times: ${problem}`);
      }
      if (existsSync(file)) {
        renameSync(file, at(dir, REFUSED_PLAN));
      }
      return stage(dir, "plan", { state: "redo", round, problem });
    }
    const cut = findings(["batches", inputs(dir).plan, `--head=${headOf(dir)}`, `--out-dir=${at(dir, "batches")}`]);
    return stage(dir, "plan", {
      state: "ready",
      round,
      repairs,
      batches: cut.batches.length,
      bodyBound: cut.body.bound,
      commentBound: cut.comment.bound,
    });
  });
}
