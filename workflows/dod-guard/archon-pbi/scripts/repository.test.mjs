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
