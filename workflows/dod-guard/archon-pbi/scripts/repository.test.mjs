import assert from "node:assert/strict";
import { test } from "node:test";
import { git, initRepo } from "../../archon-shared/scripts/testing.mjs";
import { repositoryOf } from "./repository.mjs";

const PAUSES = [2000, 8000];
const VIEWED = { status: 0, stdout: "TychoHenzen/dod-guard\n", stderr: "" };
const failed = (stderr) => ({ status: 1, stdout: "", stderr: `${stderr}\n` });
const API = "(https://api.github.com/graphql)";

// `gh repo view` as a runner that gives the replies in order, and a pause
// that records each wait.
function viewing(repo, ...replies) {
  const calls = [];
  const waits = [];
  const spawn = (...call) => {
    calls.push(call);
    return replies[calls.length - 1];
  };
  const pause = (ms) => waits.push(ms);
  const view = () => repositoryOf(repo, { spawn, pauses: PAUSES, pause });
  return { calls, waits, view };
}

test(
  "a repository check that GitHub's server fails with 504 on every try " +
    "says so and does not blame the token",
  () => {
    const line = `HTTP 504: 504 Gateway Timeout ${API}`;
    const timeout = failed(line);
    const { calls, waits, view } = viewing("C:/r", timeout, timeout, timeout);
    const said = "GitHub's server failed with HTTP 504 while gh read the " +
      "repository behind C:/r's remote";

    assert.throws(view, ({ message }) => {
      assert.ok(message.startsWith(said), message);
      assert.ok(message.includes(`(gh repo view: ${line})`), message);
      assert.doesNotMatch(message, /token|needs access/u);
      return true;
    });
    assert.equal(calls.length, PAUSES.length + 1);
    assert.deepEqual(waits, PAUSES);
  },
);

test(
  "a repository check that a 504 failed once goes on with the repository " +
    "the retry read",
  () => {
    const timeout = failed("HTTP 504: 504 Gateway Timeout");
    const { calls, view } = viewing("C:/r", timeout, VIEWED);

    assert.equal(view(), "TychoHenzen/dod-guard");
    assert.equal(calls.length, 2);
  },
);

test(
  "a repository check GitHub refused with 401, 403 or 404 stops at once " +
    "with the token advice",
  (t) => {
    const repo = initRepo(t, "pbi-view-");
    const url = "https://github.com/TychoHenzen/dod-guard.git";
    git(repo, ["remote", "add", "origin", url]);
    for (const said of [
      `HTTP 401: Bad credentials ${API}`,
      `HTTP 403: Resource not accessible by personal access token ${API}`,
      `HTTP 404: Not Found ${API}`,
    ]) {
      const { calls, waits, view } = viewing(repo, failed(said), VIEWED);

      assert.throws(view, ({ message }) => {
        assert.match(message, /^gh cannot read the repository behind /u);
        assert.ok(message.includes(`(gh repo view: ${said})`), message);
        assert.match(message, /GH_TOKEN when it is set, needs access/u);
        return true;
      });
      assert.equal(calls.length, 1);
      assert.deepEqual(waits, []);
    }
  },
);

// gh's own lines for the failures that pass on their own and are not an HTTP 502, 503 or 504. The
// retry asks again on each of them (dod-guard's snapshot-retry.mjs), so a check that still fails with
// one has failed on every try.
const PASSING = [
  `Post "https://api.github.com/graphql": net/http: TLS handshake timeout`,
  `Post "https://api.github.com/graphql": unexpected EOF`,
  "error connecting to api.github.com",
  "Something went wrong while executing your query. Please try again later.",
];

test(
  "E1: a repository check that fails on a network failure on every try " +
    "says GitHub could not be reached and gives no token advice",
  () => {
    for (const line of PASSING) {
      // gh follows its connection line with advice on a second line, which the quote leaves out.
      const reply = failed(`${line}\ncheck your internet connection or https://githubstatus.com`);
      const { calls, waits, view } = viewing("C:/r", reply, reply, reply);
      const said = "GitHub could not be reached while gh read the " +
        "repository behind C:/r's remote, on the first try and on every retry";

      assert.throws(view, ({ message }) => {
        assert.ok(message.startsWith(said), message);
        assert.ok(message.includes(`(gh repo view: ${line})`), message);
        assert.match(message, /the next run can try again/u);
        assert.doesNotMatch(message, /token|GH_TOKEN|needs access/iu);
        return true;
      });
      assert.equal(calls.length, PAUSES.length + 1);
      assert.deepEqual(waits, PAUSES);
    }
  },
);

test(
  "a repository check that a network failure failed once goes on with the " +
    "repository the retry read",
  () => {
    for (const line of PASSING) {
      const { calls, view } = viewing("C:/r", failed(line), VIEWED);

      assert.equal(view(), "TychoHenzen/dod-guard");
      assert.equal(calls.length, 2);
    }
  },
);

test(
  "a repository check whose network failure ends in a refusal on the " +
    "retry still blames the token",
  (t) => {
    const repo = initRepo(t, "pbi-view-");
    git(repo, ["remote", "add", "origin", "https://github.com/TychoHenzen/dod-guard.git"]);
    const refused = `HTTP 401: Bad credentials ${API}`;
    const { calls, view } = viewing(repo, failed(PASSING[0]), failed(refused), VIEWED);

    assert.throws(view, ({ message }) => {
      assert.ok(message.includes(`(gh repo view: ${refused})`), message);
      assert.match(message, /GH_TOKEN when it is set, needs access/u);
      return true;
    });
    assert.equal(calls.length, 2);
  },
);

test(
  "a repository view that fails with HTTP 500 or with no remote stops at " +
    "once with the advice it always gave",
  (t) => {
    const repo = initRepo(t, "pbi-view-");
    const none = viewing(repo, failed("no git remotes found"), VIEWED);

    assert.throws(none.view, ({ message }) => {
      assert.match(message, /has no git remote, so it is not a checkout of a GitHub repository/u);
      return true;
    });
    assert.equal(none.calls.length, 1);

    git(repo, ["remote", "add", "origin", "https://github.com/TychoHenzen/dod-guard.git"]);
    const server = viewing(repo, failed("gh: Server Error (HTTP 500)"), VIEWED);

    assert.throws(server.view, ({ message }) => {
      assert.match(message, /^gh cannot read the repository behind /u);
      assert.match(message, /\(gh repo view: gh: Server Error \(HTTP 500\)\)/u);
      assert.match(message, /GH_TOKEN when it is set, needs access/u);
      return true;
    });
    assert.equal(server.calls.length, 1);
  },
);
