import assert from "node:assert/strict";
import { test } from "node:test";
import { reapLimit, stallLimits, timeLeft, within } from "./time-box.mjs";

test("Keeps: ending a timed-out call's helpers holds the sweep of dead runs at most 15 s", () => {
  assert.equal(reapLimit.ms, 15_000);
});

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

test("outside every stretch git is told nothing about a stalled transfer", () => {
  assert.deepEqual(stallLimits(), {});
});

test("inside a stretch git gives up on a stalled transfer after a third of the time left", () => {
  within(9000, () => {
    const { GIT_HTTP_LOW_SPEED_LIMIT: limit, GIT_HTTP_LOW_SPEED_TIME: seconds } = stallLimits();
    assert.equal(limit, "1");
    assert.ok(seconds === "2" || seconds === "3", `seconds ${seconds}`);
  });
});

test("a stretch that has run out still gives git 1 second, the least it takes", () => {
  within(-5, () => assert.equal(stallLimits().GIT_HTTP_LOW_SPEED_TIME, "1"));
});
