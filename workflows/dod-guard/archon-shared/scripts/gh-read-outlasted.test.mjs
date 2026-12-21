import assert from "node:assert/strict";
import { test } from "node:test";
import {
  networkFailed,
  outlastedRetries,
  outlastedSnapshotRetries,
  serverFailed,
  shortageFailed,
} from "./gh-read.mjs";

const READ = "gh read the repository";
const SAID = "gh repo view: said";
const NETWORK = [
  'Post "https://api.github.com/graphql": net/http: TLS handshake timeout\n',
  'Post "https://api.github.com/graphql": unexpected EOF\n',
  "error connecting to api.github.com\n" +
    "check your internet connection or https://githubstatus.com\n",
  "Something went wrong while executing your query. Please try again later.\n",
];
const failed = (stderr, stdout = "") => ({ status: 1, stdout, stderr });

test(
  "outlastedRetries names GitHub's server for a 502, 503 or 504 and the " +
    "network for every other passing failure",
  () => {
    assert.equal(
      outlastedRetries(failed("gh: Server Error (HTTP 502)\n"), READ, SAID),
      serverFailed("502", READ, SAID),
    );
    const opening =
      "GitHub could not be reached while gh read the repository, on the " +
      "first try and on every retry (gh repo view: said)";
    for (const stderr of NETWORK) {
      const message = outlastedRetries(failed(stderr), READ, SAID);

      assert.equal(message, networkFailed(READ, SAID));
      assert.ok(message.startsWith(opening), message);
      assert.match(message, /the next run can try again/u);
      assert.doesNotMatch(message, /token|Project/iu);
    }
    const spawned = {
      status: null,
      stdout: "",
      stderr: "",
      error: new Error("spawnSync gh unexpected EOF"),
    };
    assert.equal(
      outlastedRetries(spawned, READ, SAID),
      networkFailed(READ, SAID),
    );
  },
);

test(
  "outlastedRetries says nothing for a failure the retry does not ask " +
    "again on",
  () => {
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
      assert.equal(outlastedRetries(reply, READ, "said"), "");
    }
  },
);

test(
  "outlastedSnapshotRetries reads the closure snapshot's own list of " +
    "passing failures, and not network.mjs's wider words",
  () => {
    assert.equal(
      outlastedSnapshotRetries(failed("gh: Server Error (HTTP 504)\n"), READ, SAID),
      serverFailed("504", READ, SAID),
    );
    for (const stderr of NETWORK) {
      assert.equal(
        outlastedSnapshotRetries(failed(stderr), READ, SAID),
        networkFailed(READ, SAID),
      );
    }
    const unretried = [
      "dial tcp: lookup api.github.com: no such host\n",
      "read tcp: i/o timeout\n",
      "Could not resolve host: github.com\n",
      "gh: Server Error (HTTP 500)\n",
    ];
    for (const stderr of unretried) {
      assert.equal(outlastedSnapshotRetries(failed(stderr), READ, SAID), "");
    }
  },
);

test(
  "E3: outlastedRetries quotes the memory line, and names neither an " +
    "unreachable GitHub nor the Project link",
  () => {
    const line = "fatal error: runtime: cannot allocate memory";
    const stderrs = [`${line}\n`, `gh: starting\n${line}\ngoroutine 1 [running]:\n`];
    for (const stderr of stderrs) {
      const message = outlastedRetries(failed(stderr), READ, SAID);

      assert.equal(message, shortageFailed(READ, line));
      assert.ok(message.includes(`(${line})`), message);
      assert.match(message, /the next run can try again/u);
      assert.doesNotMatch(message, /could not be reached|token|Project/iu);
    }
  },
);

test("outlastedSnapshotRetries leaves a memory shortage alone, as its list never retried it", () => {
  const reply = failed("fatal error: runtime: cannot allocate memory\n");

  assert.equal(outlastedSnapshotRetries(reply, READ, SAID), "");
});
