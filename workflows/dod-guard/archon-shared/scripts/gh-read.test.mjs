import assert from "node:assert/strict";
import { test } from "node:test";
import { retryingReads } from "./gh-read.mjs";

const PAUSES = [2000, 8000];
const ANSWER = { status: 0, stdout: "TychoHenzen/dod-guard\n", stderr: "" };
const TLS_TIMEOUT = {
  status: 1,
  stdout: "",
  stderr: 'Post "https://api.github.com/graphql": net/http: TLS handshake timeout\n',
};

// A runner that gives the replies in order, and a pause that records each wait instead of sleeping.
function scripted(...replies) {
  const calls = [];
  const waits = [];
  const run = (...call) => {
    calls.push(call);
    return replies[calls.length - 1];
  };
  const read = retryingReads(run, { pauses: PAUSES, pause: (milliseconds) => waits.push(milliseconds) });
  return { calls, waits, read };
}

test("a read that timed out in the TLS handshake runs again with the same arguments", () => {
  const { calls, waits, read } = scripted(TLS_TIMEOUT, ANSWER);

  assert.equal(read("gh", ["repo", "view"], { cwd: "C:/repo" }), ANSWER);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ["gh", ["repo", "view"], { cwd: "C:/repo" }]);
  assert.deepEqual(waits, [PAUSES[0]]);
});

test("a read that keeps failing runs three times and returns its last reply", () => {
  const busy = { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)" };
  const { calls, waits, read } = scripted(TLS_TIMEOUT, TLS_TIMEOUT, busy);

  assert.equal(read("gh", ["api", "graphql"]), busy);
  assert.equal(calls.length, PAUSES.length + 1);
  assert.deepEqual(waits, PAUSES);
});

test("a passing failure that linked-project.mjs relays on stderr runs it again", () => {
  const relayed = { status: 2, stdout: "", stderr: "linked-project failed: unexpected EOF\n" };
  const { calls, read } = scripted(relayed, ANSWER);

  assert.equal(read("node", ["linked-project.mjs"]), ANSWER);
  assert.equal(calls.length, 2);
});

test("a final answer whose stdout quotes a passing failure comes back at once", () => {
  const none = { status: 1, stdout: '{"outcome":"none","title":"gh: Server Error (HTTP 502)"}\n', stderr: "" };
  const { calls, waits, read } = scripted(none, ANSWER);

  assert.equal(read("node", ["linked-project.mjs"]), none);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("an answer, or a failure that does not pass on its own, comes back at once", () => {
  const lasting = [
    ANSWER,
    { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" },
    { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 500)" },
    { status: null, stdout: "", stderr: "", error: new Error("spawnSync gh ENOENT") },
  ];
  for (const reply of lasting) {
    const { calls, waits, read } = scripted(reply, ANSWER);

    assert.equal(read("gh", ["repo", "view"]), reply);
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  }
});
