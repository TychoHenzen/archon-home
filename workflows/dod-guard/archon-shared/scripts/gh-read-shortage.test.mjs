import assert from "node:assert/strict";
import { test } from "node:test";
import { outlastedRetries, outlastedSnapshotRetries, shortageFailed } from "./gh-read.mjs";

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
