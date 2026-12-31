// The pick's GitHub budget and one deadline, including the rate-limit retry.
import { ghLimits, withinBudget } from "../../archon-shared/scripts/gh-budget.mjs";
import { isOutOfTime, timeoutFor, waitingFor } from "./deadline.mjs";

function readLimits(deadline, seams, original) {
  try {
    return waitingFor(deadline, "the GitHub rate-limit check", () =>
      (seams.limits ?? ghLimits)({ timeout: timeoutFor(deadline) || undefined, spawn: seams.budgetSpawn }));
  } catch (error) {
    throw original && isOutOfTime(error) ? original : error;
  }
}

export function withPickBudget({ deadline = null }, seams, read) {
  const limits = (original) => readLimits(deadline, seams, original);
  const recheck = (error) => !isOutOfTime(error) && (deadline === null || Date.now() < deadline);
  return withinBudget(read, { limits, recheck });
}
