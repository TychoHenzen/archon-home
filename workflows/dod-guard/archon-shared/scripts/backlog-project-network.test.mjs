import assert from "node:assert/strict";
import { test } from "node:test";
import * as fixture from "./testing/project-lookup.mjs";

const { LINKED, PAUSES, PROJECT, REPOSITORY, failedWith, lookup } = fixture;

// gh's own lines for the failures that pass on their own and are not an HTTP
// 502, 503 or 504. The retry asks again on each of them (dod-guard's
// snapshot-retry.mjs).
const PASSING = [
  `Post "https://api.github.com/graphql": net/http: TLS handshake timeout`,
  `Post "https://api.github.com/graphql": unexpected EOF`,
  "error connecting to api.github.com",
  "Something went wrong while executing your query. Please try again later.",
];

test(
  "E2: a Project lookup that fails on a network failure on every try says " +
    "GitHub could not be reached, not that the link is missing",
  () => {
    for (const line of PASSING) {
      const reply = failedWith(line);
      const { calls, waits, find } = lookup(reply, reply, reply);
      const said =
        "GitHub could not be reached while the run looked up " +
        `${REPOSITORY}'s linked GitHub Project, on the first try and on ` +
        "every retry";
      const quoted =
        "(linked-project failed: graphql repository.projectsV2: gh failed: " +
        `${line})`;

      assert.throws(find, ({ message }) => {
        assert.ok(message.startsWith(said), message);
        assert.ok(message.includes(quoted), message);
        assert.match(message, /the next run can try again/u);
        assert.doesNotMatch(message, /has no single linked GitHub Project/u);
        return true;
      });
      assert.equal(calls.length, PAUSES.length + 1);
      assert.deepEqual(waits, PAUSES);
    }
  },
);

test(
  "a Project lookup that a network failure failed once goes on with the " +
    "Project the retry read",
  () => {
    for (const line of PASSING) {
      const { calls, find } = lookup(failedWith(line), LINKED);

      assert.deepEqual(find(), PROJECT);
      assert.equal(calls.length, 2);
    }
  },
);

test(
  "a Project lookup whose network failure ends in a refusal or in HTTP 500 " +
    "keeps the Project link advice",
  () => {
    const endings = [
      "gh: HTTP 403: Resource not accessible",
      "gh: Server Error (HTTP 500)",
    ];
    const advice = `${REPOSITORY} has no single linked GitHub Project: `;
    for (const ending of endings) {
      const failure = failedWith(PASSING[0]);
      const { calls, find } = lookup(failure, failedWith(ending), LINKED);

      assert.throws(find, ({ message }) => {
        assert.ok(message.startsWith(advice), message);
        return true;
      });
      assert.equal(calls.length, 2);
    }
  },
);

const NO_MEMORY = "fatal error: runtime: cannot allocate memory";

test(
  "E2: a Project lookup that gh's memory shortage failed once goes on with " +
    "the Project the retry read",
  () => {
    const { calls, waits, find } = lookup(failedWith(NO_MEMORY), LINKED);

    assert.deepEqual(find(), PROJECT);
    assert.equal(calls.length, 2);
    assert.deepEqual(waits, [PAUSES[0]]);
  },
);

test(
  "E3: a Project lookup that fails on a memory shortage on every try quotes " +
    "the shortage, not an unreachable GitHub or the Project link",
  () => {
    const reply = failedWith(NO_MEMORY);
    const { calls, waits, find } = lookup(reply, reply, reply);

    assert.throws(find, ({ message }) => {
      assert.ok(message.includes(NO_MEMORY), message);
      assert.match(message, /linked GitHub Project, on the first try/u);
      assert.doesNotMatch(message, /could not be reached|has no single linked/u);
      return true;
    });
    assert.equal(calls.length, PAUSES.length + 1);
    assert.deepEqual(waits, PAUSES);
  },
);
