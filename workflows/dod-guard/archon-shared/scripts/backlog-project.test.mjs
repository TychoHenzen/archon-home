import assert from "node:assert/strict";
import { test } from "node:test";
import * as fixture from "./testing/project-lookup.mjs";

const { LINKED, PAUSES, PROJECT, REPOSITORY, failedWith, lookup } = fixture;

test(
  "a Project lookup that GitHub's server fails with 502 on every try says " +
    "so, not that the link is missing",
  () => {
    const busy = failedWith("gh: Server Error (HTTP 502)");
    const { calls, waits, find } = lookup(busy, busy, busy);
    const said = "GitHub's server failed with HTTP 502 while the run " +
      `looked up ${REPOSITORY}'s linked GitHub Project`;

    assert.throws(find, ({ message }) => {
      assert.ok(message.startsWith(said), message);
      assert.match(message, /\(linked-project failed: .*\(HTTP 502\)\)/u);
      assert.doesNotMatch(message, /has no single linked GitHub Project/u);
      return true;
    });
    assert.equal(calls.length, PAUSES.length + 1);
    assert.deepEqual(waits, PAUSES);
  },
);

test(
  "a Project lookup that a 503 failed once goes on with the Project the " +
    "retry read",
  () => {
    const unavailable = failedWith("gh: HTTP 503: Service Unavailable");
    const { calls, find } = lookup(unavailable, LINKED);

    assert.deepEqual(find(), PROJECT);
    assert.equal(calls.length, 2);
  },
);

test(
  "a Project lookup GitHub refused with 401, 403 or 404 stops at once with " +
    "the Project link advice",
  () => {
    const none = { outcome: "none", repository: REPOSITORY, projects: [] };
    const forbidden = "Resource not accessible by personal access token";
    const refusals = [
      failedWith("gh: HTTP 401: Bad credentials"),
      failedWith(`gh: HTTP 403: ${forbidden}`),
      failedWith("gh: HTTP 404: Not Found"),
      { status: 1, stdout: `${JSON.stringify(none)}\n`, stderr: "" },
    ];
    const advice = `${REPOSITORY} has no single linked GitHub Project: `;
    for (const refused of refusals) {
      const { calls, waits, find } = lookup(refused, LINKED);

      assert.throws(find, ({ message }) => {
        assert.ok(message.startsWith(advice), message);
        return true;
      });
      assert.equal(calls.length, 1);
      assert.deepEqual(waits, []);
    }
  },
);
