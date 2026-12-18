import assert from "node:assert/strict";
import { test } from "node:test";
import { timeLeft, within } from "./time-box.mjs";

test("outside every stretch a call has no limit", () => {
  assert.equal(timeLeft(), undefined);
});

test("inside a stretch a call gets what is left of it, and the limit is gone after it", () => {
  within(60_000, () => {
    const left = timeLeft();
    assert.ok(left > 0 && left <= 60_000, `left ${left}`);
  });
  assert.equal(timeLeft(), undefined);
});

test("a stretch that has run out leaves a call 1 millisecond", () => {
  within(-5, () => assert.equal(timeLeft(), 1));
});

test("a stretch inside another one has its own limit, and the outer one comes back", () => {
  within(60_000, () => {
    within(10, () => assert.ok(timeLeft() <= 10));
    assert.ok(timeLeft() > 10);
  });
});

test("the limit is lifted when the work throws", () => {
  assert.throws(() => within(60_000, () => { throw new Error("stop"); }), /stop/u);
  assert.equal(timeLeft(), undefined);
});
