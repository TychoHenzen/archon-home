import assert from "node:assert/strict";
import { test } from "node:test";
import { DISK_RESERVE_MB, diskShortfall, freeDiskMb, LOW_DISK } from "./disk.mjs";

test("the free space is the blocks a user may still take, in whole megabytes", () => {
  const read = () => ({ bavail: 2561, bfree: 9999, bsize: 4096 });
  assert.equal(freeDiskMb("C:/x", read), 10);
});

test("a machine that does not say how much is left has none to report, and no shortfall", () => {
  const refuses = () => {
    throw new Error("EPERM");
  };
  assert.equal(freeDiskMb("C:/x", refuses), null);
  assert.equal(diskShortfall(null), "");
});

test("space at or above the reserve is no shortfall", () => {
  assert.equal(diskShortfall(DISK_RESERVE_MB), "");
});

test("space below the reserve says how much is left and how much the queues keep free", () => {
  const reason = diskShortfall(DISK_RESERVE_MB - 1);
  assert.ok(reason.startsWith(LOW_DISK), reason);
  assert.match(reason, new RegExp(`${DISK_RESERVE_MB - 1} MB free, below the ${DISK_RESERVE_MB} MB`, "u"));
});
