import assert from "node:assert/strict";
import { test } from "node:test";
import { apply } from "./refine-spec.mjs";
import { initialRequests, setup } from "./testing/refine-spec-fixture.mjs";

const failureRunner = (failure) => (args) => {
  if (args[1] === "edit" && failure === "publication") throw new Error("publication failed");
  if (args[1] === "view") return JSON.stringify({ body: "different body" });
  return "";
};

function checkFailedPublication(t, failure, expected) {
  const { artifacts, dodGuard, state, runRequestAction } = setup(t, {
    requests: [initialRequests[0]],
  });
  assert.throws(
    () => apply(
      { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
      failureRunner(failure),
      runRequestAction,
    ),
    expected,
  );
  assert.deepEqual(state.requests, [initialRequests[0]]);
  assert.equal(state.calls.some(([kind, action]) => kind === "request" && action === "clear"), false);
}

test("E3: publication failure or mismatched readback leaves the handled request active", async (t) => {
  await t.test("publication", (subtest) => checkFailedPublication(subtest, "publication", /publication failed/u));
  await t.test("readback", (subtest) => checkFailedPublication(subtest, "readback", /did not read back/u));
});

test("E4: retry after a clear failure that already took effect stays safe", (t) => {
  const { artifacts, dodGuard, state, runGh } = setup(t);
  let clearAttempts = 0;
  const runRequestAction = ({ action, comments }) => {
    state.calls.push(["request", action, comments]);
    if (action === "clear" && ++clearAttempts === 1) {
      state.requests = state.requests.filter(({ commentId }) => !comments.includes(commentId));
      throw new Error("clear did not complete");
    }
    if (action === "clear") {
      state.requests = state.requests.filter(({ commentId }) => !comments.includes(commentId));
    }
    return { ok: true, requests: [...state.requests] };
  };
  const args = { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard };

  assert.throws(() => apply(args, runGh, runRequestAction), /clear did not complete/u);
  assert.deepEqual(state.requests, [initialRequests[1]]);
  apply(args, runGh, runRequestAction);

  assert.deepEqual(state.requests, [initialRequests[1]]);
  assert.equal(clearAttempts, 1);
});

test("apply verifies that the addressed request matches prepared and live comments", (t) => {
  const { artifacts, dodGuard, state, runGh, runRequestAction } = setup(t, {
    requests: [initialRequests[0]],
  });
  const changedRequest = ({ action, comments }) => {
    state.calls.push(["request", action, comments]);
    return { ok: true, requests: [{ commentId: 7, reason: "a different request" }] };
  };

  assert.throws(
    () => apply(
      { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
      runGh,
      changedRequest,
    ),
    /no longer matches the prepared request/u,
  );
  assert.equal(state.calls.some(([kind]) => kind === "gh"), false);
});
