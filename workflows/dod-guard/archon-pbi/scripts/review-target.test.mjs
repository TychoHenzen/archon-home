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

test("verifiedReviewTarget refuses malformed selection before any GitHub read", () => {
  let calls = 0;
  const read = () => { calls++; };
  const malformed = [undefined, "", "only-owner", "o/r/extra", "o/../", "o/..", "o/.",
    "../r", "o/r?query", "o/r\n"];
  for (const repository of malformed) {
    assert.throws(() => verifiedReviewTarget(repository, 367, read), /Expected selected review repository/u);
  }
  for (const pr of [undefined, NaN, 0, -1, 1.5, "367"]) {
    assert.throws(() => verifiedReviewTarget("o/r", pr, read), /Expected selected review pull request number/u);
  }
  assert.equal(calls, 0);
});
