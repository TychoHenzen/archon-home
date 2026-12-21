// Blank text is not a message: a status failure whose output is only blank
// text printed nothing (#231), and one with a message on either stream did not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { liveRuns, SilentStatus } from "./runs.mjs";

const failed = { stdout: "", stderr: "", status: 1, signal: null };
const run = (result) => () => liveRuns(".", () => ({ ...failed, ...result }));

test("a status failure whose stderr and stdout are only blank text printed nothing", () => {
  assert.throws(run({ stderr: " \n", stdout: "\n" }), SilentStatus);
});

test("a message on stdout still counts when stderr holds only a newline", () => {
  const message = "archon workflow status ended with exit code 1: error: database is locked";
  const error = (() => {
    try {
      run({ stderr: "\n", stdout: "error: database is locked" })();
    } catch (thrown) {
      return thrown;
    }
    return null;
  })();
  assert.equal(error.message, message);
  assert.equal(error instanceof SilentStatus, false);
});

test("a message on stderr wins over one on stdout", () => {
  assert.throws(run({ stderr: "from stderr", stdout: "from stdout" }), /: from stderr$/u);
});
