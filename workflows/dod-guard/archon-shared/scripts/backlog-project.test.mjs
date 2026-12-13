import assert from "node:assert/strict";
import { test } from "node:test";
import { linkedProject } from "./backlog.mjs";

const PAUSES = [2000, 8000];
const REPOSITORY = "TychoHenzen/CardCleaner";
const PROJECT = { ownerLogin: "TychoHenzen", number: 7, title: "Board" };
const LINKED = {
  status: 0,
  stdout: `${JSON.stringify({ outcome: "resolved", project: PROJECT })}\n`,
  stderr: "",
};
const failedWith = (said) => ({
  status: 2,
  stdout: "",
  stderr:
    "linked-project failed: graphql repository.projectsV2: gh failed: " +
    `${said}\n`,
});

// linked-project.mjs as a runner that gives the replies in order, and a
// pause that records each wait.
function lookup(...replies) {
  const calls = [];
  const waits = [];
  const run = (...call) => {
    calls.push(call);
    return replies[calls.length - 1];
  };
  const retry = { pauses: PAUSES, pause: (ms) => waits.push(ms) };
  const find = () => linkedProject(run, REPOSITORY, retry);
  return { calls, waits, find };
}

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

// gh's own lines for the failures that pass on their own and are not an HTTP 502, 503 or 504. The
// retry asks again on each of them (dod-guard's snapshot-retry.mjs).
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
      const said = "GitHub could not be reached while the run " +
        `looked up ${REPOSITORY}'s linked GitHub Project, on the first try and on every retry`;

      assert.throws(find, ({ message }) => {
        assert.ok(message.startsWith(said), message);
        assert.ok(message.includes(`(linked-project failed: graphql repository.projectsV2: gh failed: ${line})`), message);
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
    for (const ending of ["gh: HTTP 403: Resource not accessible", "gh: Server Error (HTTP 500)"]) {
      const { calls, find } = lookup(failedWith(PASSING[0]), failedWith(ending), LINKED);

      assert.throws(find, ({ message }) => {
        assert.ok(message.startsWith(`${REPOSITORY} has no single linked GitHub Project: `), message);
        return true;
      });
      assert.equal(calls.length, 2);
    }
  },
);
