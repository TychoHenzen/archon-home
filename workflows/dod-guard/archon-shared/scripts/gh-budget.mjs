// GitHub gives one user 5000 REST calls and 5000 GraphQL points an hour, and every queue of every
// repository draws on that one budget. A queue that starts its reads with too little left fails half
// way, and on 2026-12-02, 2026-12-03 and 2026-12-06 merge and refine queue runs failed that way. So a
// queue first asks how much is left, and when too little is, it skips this tick instead of failing:
// the budget refills each hour, and the next tick reads again. Asking costs nothing, because GitHub
// does not count `gh api rate_limit` against the budget.
import { spawnSync } from "node:child_process";
import { countRequests } from "./gh-tally.mjs";

// ASSUMPTION: one closure snapshot made about 200 REST calls in December 2026 (write-off's took 194 for
// 97 issues and 38 pull requests, and CardCleaner's and dod-guard's projects are about as large), and
// the merge queue takes two when it applies the closure plan. 500 leaves room for both and for the
// stage that runs after them. The queues spend far fewer GraphQL points than REST calls, so the same
// reserve leaves GraphQL more room than it needs.
export const RESERVE = 500;

const NAMES = { core: "the REST budget", graphql: "the GraphQL budget" };

// Every reason a short budget gives starts this way, so daily-review can count the ticks it cost.
export const LOW_BUDGET = "GitHub's API budget is low";

export class BudgetShort extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "BudgetShort";
  }
}

// `gh api rate_limit`'s resources, or null when gh cannot say. This one read is tried once. A queue
// whose budget cannot be read goes on to its reads: the closure snapshot retries a passing network
// failure itself, and the scripts' own gh reads retry one through gh-read.mjs.
export function ghLimits({ timeout, spawn = spawnSync } = {}) {
  countRequests({ free: 1 });
  const reply = spawn("gh", ["api", "rate_limit"], { encoding: "utf8", timeout });
  if (timeout && reply.error?.code === "ETIMEDOUT") throw reply.error;
  if (reply.status !== 0) {
    return null;
  }
  try {
    return JSON.parse(reply.stdout).resources ?? null;
  } catch {
    return null;
  }
}

const clock = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 16);

// Why the budget is too short to start, or "" when it is not. `resources` is what ghLimits returns.
export function shortfall(resources, reserve = RESERVE) {
  const short = Object.keys(NAMES).filter((name) => resources?.[name]?.remaining < reserve);
  if (short.length === 0) {
    return "";
  }
  const left = short.map((name) => {
    const { remaining, limit, reset } = resources[name];
    return `${NAMES[name]} has ${remaining} of ${limit} left until ${clock(reset)} UTC`;
  });
  return `${LOW_BUDGET} (${left.join(", and ")}), below the ${reserve} a queue keeps in reserve, so this tick waits for the next`;
}

// Runs `reads` when the budget allows them, and throws BudgetShort when it does not. A failure while
// the budget is short counts as the budget's, whatever its text says, because the closure snapshot
// words GitHub's rate-limit answer in a failure line that nothing here parses for it.
export function withinBudget(reads, { limits = ghLimits, reserve = RESERVE, recheck = () => true } = {}) {
  const before = shortfall(limits(), reserve);
  if (before) {
    throw new BudgetShort(before);
  }
  try {
    return reads();
  } catch (error) {
    if (!recheck(error)) throw error;
    const after = shortfall(limits(error), reserve);
    if (after) {
      throw new BudgetShort(after, { cause: error });
    }
    throw error;
  }
}

export function isBudgetShort(error) {
  return error?.name === "BudgetShort";
}

// Runs `work`, and gives back `deferred(reason)` instead of throwing when the budget was short.
export function unlessShort(work, deferred) {
  try {
    return work();
  } catch (error) {
    if (isBudgetShort(error)) {
      return deferred(error.message);
    }
    throw error;
  }
}
