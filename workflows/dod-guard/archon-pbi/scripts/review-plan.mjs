// review-pr "Plan" as pbi-step nodes, one planner round per turn of the
// review-plan loop. The planner returns its plan, and this script saves it,
// completes its scanner lists (review-plan-repair.mjs) and checks it with
// review-findings.mjs before any judge runs. A refused plan goes back to a
// fresh planner with the refusal and the plan it refused.
//
// Until 2026-12-27 the plan had no correction round, unlike the judges and
// the merge pass. One refused plan stopped the review, the resolver held the
// root, and a second stop parked it for the owner: odd-assembly #36, #37 and
// #42 were parked over a missing risk text, a question 12 characters too
// long and one omitted scanner id.
import { existsSync, renameSync, rmSync } from "node:fs";
import { at, findings, headOf, inputs, readJson, readStage, stage, step, writeJson } from "./review-io.mjs";
import { completeScanner, planOf, settleScanner } from "./review-plan-repair.mjs";
import { oneLine, stagesBefore } from "./review-steps.mjs";

// The planner's rounds: the first plan and two corrections.
// ASSUMPTION: dod-guard's review-pr gives its planner one correction, for a
// planner the main thread briefs with the exact message. A queue's planner
// is a fresh session on a smaller model, and a parked root costs the owner
// more than a third planner session does, so it gets two.
export const PLAN_ROUNDS = 3;

// The plan the last round returned and check-plan refused, kept for the
// planner of the next round to correct (review.mjs reviewScope).
export const REFUSED_PLAN = "plan-refused.json";

const stopped = (dir) => stagesBefore("plan").some((before) => readStage(dir, before)?.state !== "ready");

// Whether this round's planner runs, and what the last plan was refused for.
export function planRound({ dir }) {
  const planned = readStage(dir, "plan");
  const run = !stopped(dir) && (planned === null || planned.state === "redo");
  return JSON.stringify({ state: run ? "run" : "halt", correction: run ? (planned?.problem ?? "") : "" });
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

// The reply's plan with its scanner lists completed, and on the last round
// cut down to what check-plan accepts. Saved as plan.json, then checked.
function checked(dir, reply, last) {
  const violations = readJson(at(dir, "violations.json"));
  const completed = completeScanner(planIn(reply), violations);
  const settled = last ? settleScanner(completed.plan, violations) : { plan: completed.plan, repairs: [] };
  writeJson(at(dir, "plan.json"), settled.plan);
  const lists = [`--slots=${at(dir, "slots.json")}`, `--violations=${at(dir, "violations.json")}`];
  findings(["check-plan", inputs(dir).plan, ...lists]);
  return [...completed.repairs, ...settled.repairs];
}

// Saves and checks one planner reply. A refusal is a "redo" stage while a
// round is left, and the refused plan moves aside for the next planner. The
// last round's refusal throws, so the stage is "blocked" and the review stops.
// Once the plan passes, `batches` cuts it into the batch files that
// review-findings.mjs checks answers by (review-judge.mjs checkAnswers), and
// reports the largest body and inline comment the review can post. No plan
// changes those bounds, so a bound over its cap stops the review at once.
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
