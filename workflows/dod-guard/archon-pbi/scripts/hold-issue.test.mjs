// holdIssue on one fake issue: which park it writes, and the comment with
// the whole reason that it keeps beside a hold that cuts the reason short.

import assert from "node:assert/strict";
import { test } from "node:test";
import { adviceBody, adviceOn } from "./advice.mjs";
import { STUCK_TIMEOUT, TIMEOUT_RETRIES, holdOf, retryNote } from "./parks.mjs";
import { holdIssue } from "./hold.mjs";
import { fakeIssue, parksOn, post } from "./testing/fake-issue.mjs";

const SHORT = "review-pr stopped: 502";
const LONG = `${"word ".repeat(100)}end`;
const EARLIER = "an earlier hold's reason";

const hold = (hub, reason) =>
  holdIssue({ repository: "o/r", issue: 5, reason }, hub.deps);
const besideHold = (hub) => adviceOn(hub.comments).map(({ reason }) => reason);
const fails = () => {
  throw new Error("gh api failed:\nHTTP 502");
};

// The owner asked on 2026-11-27 that a stop the workflow cannot remove never
// becomes a question: it is held, tried once more, then left stuck.
test("holdIssue holds quietly once, then leaves the issue stuck", () => {
  const [first, retried, unread] = [fakeIssue(), fakeIssue(), fakeIssue()];
  post(retried, retryNote("it stopped"));
  unread.deps.comments = fails;
  const parks = [first, retried, unread].map((hub) => {
    assert.equal(hold(hub, SHORT).ok, true);
    return parksOn(hub)[0];
  });
  assert.deepEqual(
    parks.map(({ blocked }) => holdOf(blocked)),
    [
      { stuck: false, reason: SHORT },
      { stuck: true, reason: SHORT },
      { stuck: false, reason: SHORT },
    ],
    "a failed read of the retry costs one more try, never a question",
  );
  const unasked = ({ unblocksWhen }) => unblocksWhen.includes("No question");
  assert.ok(parks.every(unasked));
});

test("holdIssue posts beside it a reason its hold comment cuts short", () => {
  const long = fakeIssue();
  const held = hold(long, LONG);
  assert.deepEqual([held.ok, held.problem], [true, null]);
  assert.deepEqual(besideHold(long), [LONG]);
  const short = fakeIssue();
  hold(short, SHORT);
  assert.deepEqual(besideHold(short), [], "a reason quoted whole needs none");
});

test("a new hold removes the advice of a hold that is gone", () => {
  const gone = fakeIssue();
  post(gone, adviceBody(EARLIER));
  hold(gone, SHORT);
  assert.deepEqual(besideHold(gone), []);
  hold(gone, LONG);
  assert.deepEqual(besideHold(gone), [], "none beside a park not its own");

  const parked = fakeIssue();
  parked.deps.park({ action: "park", blocked: "an earlier park" });
  post(parked, adviceBody(EARLIER));
  hold(parked, LONG);
  assert.deepEqual(besideHold(parked), [EARLIER], "its comments stay too");
});

test("a failed write beside the hold leaves the issue held and says so", () => {
  const hub = fakeIssue();
  post(hub, adviceBody(EARLIER));
  const held = holdIssue({ repository: "o/r", issue: 5, reason: LONG }, {
    ...hub.deps,
    note: fails,
    drop: fails,
  });
  assert.deepEqual([held.ok, parksOn(hub).length], [true, 1]);
  const said = "gh api failed: HTTP 502";
  assert.equal(
    held.problem,
    `held, but an earlier hold's whole reason stayed: ${said}; ` +
      `the whole reason was not posted beside the hold: ${said}`,
  );
});

// write-off #142 on 2026-12-12: a smoke check ran past 20 minutes, then a
// listing of Claude's plugins ran past its limit, and the issue was left
// stuck though neither stop had to do with it (owner, 2026-12-13).
test("a stop on a timeout is held for a retry without spending the one retry, until its own retries run out", () => {
  const TIMEOUT = "Step check of the build queue's run failed on #57: Bash node 'check' timed out after 1200000ms.";
  const held = (hub, reason) => {
    assert.equal(hold(hub, reason).ok, true);
    return holdOf(parksOn(hub).at(-1).blocked).stuck;
  };
  // A timeout after the one retry is spent is still retried.
  const spent = fakeIssue();
  post(spent, retryNote("it stopped"));
  assert.equal(held(spent, TIMEOUT), false);

  // A timeout's retry note leaves the one retry for a stop of another kind.
  const timedOut = fakeIssue();
  post(timedOut, retryNote(TIMEOUT));
  assert.equal(held(timedOut, SHORT), false);

  // After TIMEOUT_RETRIES retries the next timeout leaves the issue stuck.
  const after = (retries) => {
    const hub = fakeIssue();
    for (let retry = 0; retry < retries; retry += 1) {
      post(hub, retryNote(TIMEOUT));
    }
    return hub;
  };
  assert.equal(held(after(TIMEOUT_RETRIES - 1), TIMEOUT), false);
  const hanging = after(TIMEOUT_RETRIES);
  assert.equal(held(hanging, TIMEOUT), true);
  assert.ok(parksOn(hanging).at(-1).blocked.startsWith(STUCK_TIMEOUT));
});
