import assert from "node:assert/strict";
import { test } from "node:test";
import { outlastedRetries, outlastedSnapshotRetries, retryingReads, shortageFailed } from "./gh-read.mjs";

const READ = "gh read the repository";
const SAID = "gh repo view: said";
const LINE = "fatal error: runtime: cannot allocate memory";
const failed = (stderr) => ({ status: 1, stdout: "", stderr });

test(
  "E3: outlastedRetries quotes the memory line, and names neither an " +
    "unreachable GitHub nor the Project link",
  () => {
    for (const stderr of [`${LINE}\n`, `gh: starting\n${LINE}\ngoroutine 1 [running]:\n`]) {
      const message = outlastedRetries(failed(stderr), READ, SAID);

      assert.equal(message, shortageFailed(READ, LINE));
      assert.ok(message.includes(`(${LINE})`), message);
      assert.match(message, /the next run can try again/u);
      assert.doesNotMatch(message, /could not be reached|token|Project/iu);
    }
  },
);

test("outlastedSnapshotRetries leaves a memory shortage alone, as its list never retried it", () => {
  assert.equal(outlastedSnapshotRetries(failed(`${LINE}\n`), READ, SAID), "");
});

test("a read Windows ended with a no-memory exit status and no output is tried again", () => {
  for (const status of [3221225495, 3221225773]) {
    const calls = [];
    const replies = [{ status, stdout: "", stderr: "" }, { status: 0, stdout: "{}", stderr: "" }];
    const read = retryingReads((...call) => (calls.push(call), replies[calls.length - 1]), {
      pauses: [1],
      pause: () => {},
    });

    assert.equal(read("gh", ["repo", "view"]).status, 0, String(status));
    assert.equal(calls.length, 2, String(status));
  }
});

test("a read that ended with another exit status and no output is not tried again", () => {
  const calls = [];
  const read = retryingReads((...call) => (calls.push(call), { status: 1, stdout: "", stderr: "" }), {
    pauses: [1],
    pause: () => {},
  });

  assert.equal(read("gh", ["repo", "view"]).status, 1);
  assert.equal(calls.length, 1);
});
