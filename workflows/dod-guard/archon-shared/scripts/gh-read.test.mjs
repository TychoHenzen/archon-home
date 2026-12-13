import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ghCalls,
  isGhRead,
  isNotFound,
  networkFailed,
  outlastedRetries,
  retryingGhReads,
  retryingReads,
  serverFailed,
  serverFailure,
} from "./gh-read.mjs";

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

test("isGhRead knows a read from a write, and counts a call it does not know as a write", () => {
  const reads = [
    ["issue", "list", "--repo", "o/r", "--json", "number"],
    ["repo", "view", "--json", "defaultBranchRef"],
    ["search", "issues", "--repo", "o/r", "dod-guard-parked"],
    ["api", "repos/o/r/issues/5"],
    ["api", "--paginate", "--slurp", "repos/o/r/issues/5/comments?per_page=100"],
    ["api", "user", "--jq", ".login"],
    ["api", "-X", "GET", "repos/o/r/issues", "-f", "state=open"],
    ["api", "graphql", "-f", "query=\nquery($owner: String!) { repository(owner: $owner) { id } }", "-f", "owner=o"],
  ];
  const writes = [
    ["issue", "create", "--repo", "o/r", "--title", "list"],
    ["issue", "edit", "5", "--repo", "o/r", "--add-label", "view"],
    ["issue", "close", "5"],
    ["label", "create", "x", "--force"],
    ["pr", "merge", "7"],
    ["api", "-X", "POST", "repos/o/r/issues/5/comments", "--input", "body.json"],
    ["api", "--method", "PATCH", "repos/o/r/issues/comments/9", "-f", "body=x"],
    ["api", "--method=DELETE", "repos/o/r/issues/comments/9"],
    ["api", "-XPOST", "repos/o/r/issues/5/comments"],
    ["api", "repos/o/r/issues/5/comments", "-f", "body=x"],
    ["api", "repos/o/r/issues/5/comments", "-fbody=x"],
    ["api", "graphql", "-f", "query=mutation { closeIssue(input: {}) { clientMutationId } }"],
    ["api", "graphql", "-F", "query=@file.graphql"],
    ["workflow", "run", "ci.yml"],
  ];
  for (const args of reads) {
    assert.equal(isGhRead(args), true, args.join(" "));
  }
  for (const args of writes) {
    assert.equal(isGhRead(args), false, args.join(" "));
  }
});

// A runner shared by reads and writes, as discoveries.mjs's runProcess is.
function shared(...replies) {
  const calls = [];
  const waits = [];
  const run = (...call) => {
    calls.push(call);
    return replies[calls.length - 1];
  };
  const seams = { pauses: PAUSES, pause: (milliseconds) => waits.push(milliseconds) };
  return { calls, waits, run, seams };
}

test("a shared runner retries a gh read, and runs a write or another command once only", () => {
  const read = shared(TLS_TIMEOUT, ANSWER);
  assert.equal(retryingGhReads(read.run, read.seams)("gh", ["api", "repos/o/r/issues/5"]), ANSWER);
  assert.equal(read.calls.length, 2);
  assert.deepEqual(read.waits, [PAUSES[0]]);

  const write = shared(TLS_TIMEOUT, ANSWER);
  const post = ["api", "-X", "POST", "repos/o/r/issues/5/comments", "--input", "body.json"];
  assert.equal(retryingGhReads(write.run, write.seams)("gh", post), TLS_TIMEOUT);
  assert.equal(write.calls.length, 1);
  assert.deepEqual(write.waits, []);

  const other = shared(TLS_TIMEOUT, ANSWER);
  assert.equal(retryingGhReads(other.run, other.seams)("node", ["project-status.mjs", "list"]), TLS_TIMEOUT);
  assert.equal(other.calls.length, 1);
});

test("ghCalls returns a retried read's stdout, and throws the caller's words with gh's stderr kept", () => {
  const failure = (args, said) => `gh ${args[0]} failed: ${said}`;
  const flaky = shared(TLS_TIMEOUT, ANSWER);
  assert.equal(ghCalls({ ...flaky.seams, spawn: flaky.run, failure })(["repo", "view"]), ANSWER.stdout);
  assert.deepEqual(flaky.calls[1], ["gh", ["repo", "view"], { encoding: "utf8" }]);

  const gone = shared({ status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" });
  const missing = shared({ status: 1, stdout: '{"message":"HTTP 404 in a quoted comment"}', stderr: "gh: Server Error (HTTP 500)\n" });
  const thrown = (made) => {
    try {
      ghCalls({ ...made.seams, spawn: made.run, failure })(["api", "repos/o/r/issues/5"]);
    } catch (error) {
      return error;
    }
    return null;
  };
  const notFound = thrown(gone);
  assert.equal(notFound.message, "gh api failed: gh: Not Found (HTTP 404)");
  assert.equal(isNotFound(notFound), true);
  assert.equal(gone.calls.length, 1);
  assert.equal(isNotFound(thrown(missing)), false);
  assert.equal(isNotFound(new Error("HTTP 404")), false);
});

test("only a 502, 503 or 504 on stderr counts as GitHub's server failing", () => {
  const failed = (stderr, stdout = "") => ({ status: 1, stdout, stderr });

  assert.equal(serverFailure(failed("gh: Server Error (HTTP 502)\n")), "502");
  assert.equal(serverFailure(failed("HTTP 503: Service Unavailable\n")), "503");
  assert.equal(serverFailure(failed("HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)\n")), "504");
  assert.equal(serverFailure(failed("gh: Server Error (HTTP 500)\n")), "");
  assert.equal(serverFailure(failed("HTTP 403: Resource not accessible by personal access token\n")), "");
  assert.equal(serverFailure(failed(TLS_TIMEOUT.stderr)), "");
  assert.equal(serverFailure(failed("", '{"title":"gh: Server Error (HTTP 502)"}\n')), "");
});

test("outlastedRetries names GitHub's server for a 502, 503 or 504 and the network for every other passing failure", () => {
  const failed = (stderr, stdout = "") => ({ status: 1, stdout, stderr });
  const read = "gh read the repository";
  const said = "gh repo view: said";

  assert.equal(
    outlastedRetries(failed("gh: Server Error (HTTP 502)\n"), read, said),
    serverFailed("502", read, said),
  );
  const network = [
    TLS_TIMEOUT.stderr,
    'Post "https://api.github.com/graphql": unexpected EOF\n',
    "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n",
    "Something went wrong while executing your query. Please try again later.\n",
  ];
  for (const stderr of network) {
    const message = outlastedRetries(failed(stderr), read, said);

    assert.equal(message, networkFailed(read, said));
    assert.match(message, /^GitHub could not be reached while gh read the repository, on the first try and on every retry \(gh repo view: said\)/u);
    assert.match(message, /the next run can try again/u);
    assert.doesNotMatch(message, /token|Project/iu);
  }
  assert.equal(
    outlastedRetries({ status: null, stdout: "", stderr: "", error: new Error("spawnSync gh unexpected EOF") }, read, said),
    networkFailed(read, said),
  );
});

test("outlastedRetries says nothing for a failure the retry does not ask again on", () => {
  const failed = (stderr, stdout = "") => ({ status: 1, stdout, stderr });
  const refused = [
    failed("gh: Server Error (HTTP 500)\n"),
    failed("HTTP 401: Bad credentials\n"),
    failed("HTTP 403: Resource not accessible by personal access token\n"),
    failed("HTTP 404: Not Found\n"),
    failed(""),
    failed("", '{"title":"gh: Server Error (HTTP 502)"}\n'),
    failed("", "TLS handshake timeout quoted by an answer\n"),
  ];
  for (const reply of refused) {
    assert.equal(outlastedRetries(reply, "gh read the repository", "said"), "");
  }
});
