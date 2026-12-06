import assert from "node:assert/strict";
import { test } from "node:test";
import { BudgetShort, RESERVE, shortfall, unlessShort, withinBudget } from "./gh-budget.mjs";

// 2026-12-06 15:00 UTC, when the budget refills.
const RESET = Date.UTC(2026, 11, 6, 15, 0) / 1000;
const plenty = { core: { limit: 5000, remaining: 4200, reset: RESET }, graphql: { limit: 5000, remaining: 4900, reset: RESET } };
const spent = { ...plenty, core: { limit: 5000, remaining: 0, reset: RESET } };

// A limits reader that gives the answers in order and counts how often it was asked.
function scripted(...answers) {
  const asked = [];
  const limits = () => {
    asked.push(true);
    return answers[asked.length - 1];
  };
  return { asked, limits };
}

test("a budget above the reserve has no shortfall", () => {
  assert.equal(shortfall(plenty), "");
});

test("a budget below the reserve says which budget, how much is left, and when it refills", () => {
  const reason = shortfall(spent);

  assert.match(reason, /the REST budget has 0 of 5000 left until 15:00 UTC/u);
  assert.match(reason, new RegExp(`below the ${RESERVE}`, "u"));
  assert.doesNotMatch(reason, /GraphQL/u);
});

test("a budget gh could not read is not short, so the reads go ahead", () => {
  assert.equal(shortfall(null), "");
});

test("reads do not start while the budget is short", () => {
  const { limits } = scripted(spent);
  let read = false;

  assert.throws(
    () =>
      withinBudget(
        () => {
          read = true;
        },
        { limits },
      ),
    BudgetShort,
  );
  assert.equal(read, false);
});

test("reads that fail once the budget ran out fail as a short budget, keeping the first failure", () => {
  const { limits } = scripted(plenty, spent);
  const failure = new Error("Command failed: node closure.mjs snapshot");

  assert.throws(
    () =>
      withinBudget(
        () => {
          throw failure;
        },
        { limits },
      ),
    (error) => error instanceof BudgetShort && error.cause === failure,
  );
});

test("reads that fail while the budget is fine fail with their own error", () => {
  const { limits } = scripted(plenty, plenty);
  const failure = new Error("gh: Not Found (HTTP 404)");

  assert.throws(
    () =>
      withinBudget(
        () => {
          throw failure;
        },
        { limits },
      ),
    (error) => error === failure,
  );
});

test("reads within the budget return their answer and ask for the budget once", () => {
  const { asked, limits } = scripted(plenty);

  assert.equal(
    withinBudget(() => "answer", { limits }),
    "answer",
  );
  assert.equal(asked.length, 1);
});

test("unlessShort turns a short budget into the caller's deferral and lets other failures through", () => {
  const deferred = (reason) => ({ state: "busy", reason });

  assert.deepEqual(
    unlessShort(() => {
      throw new BudgetShort("low");
    }, deferred),
    { state: "busy", reason: "low" },
  );
  assert.throws(
    () =>
      unlessShort(() => {
        throw new Error("other");
      }, deferred),
    /other/u,
  );
});
