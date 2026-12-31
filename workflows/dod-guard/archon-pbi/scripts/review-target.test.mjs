import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedReviewTarget } from "./review-target.mjs";

test("verifiedReviewTarget returns an open same-repository pull request head", () => {
  const pull = {
    state: "open",
    head: { repo: { full_name: "o/r" }, ref: "actual", sha: "a".repeat(40) },
  };
  assert.deepEqual(verifiedReviewTarget("o/r", 325, () => pull), {
    branch: "actual",
    head: "a".repeat(40),
  });
});

test("verifiedReviewTarget refuses closed pull requests", () => {
  const pull = { state: "closed" };
  assert.throws(() => verifiedReviewTarget("o/r", 325, () => pull), /not open/u);
});

test("verifiedReviewTarget refuses forked pull requests", () => {
  const pull = { state: "open", head: { repo: { full_name: "fork/r" }, ref: "actual", sha: "a".repeat(40) } };
  assert.throws(() => verifiedReviewTarget("o/r", 325, () => pull), /same-repository head/u);
});

test("verifiedReviewTarget refuses incomplete pull request heads", () => {
  const pull = { state: "open", head: { repo: { full_name: "o/r" }, ref: "actual", sha: "short" } };
  assert.throws(() => verifiedReviewTarget("o/r", 325, () => pull), /same-repository head/u);
});
