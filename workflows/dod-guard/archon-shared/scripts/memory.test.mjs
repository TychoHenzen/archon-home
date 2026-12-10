import assert from "node:assert/strict";
import { test } from "node:test";
import { availableMb, LOW_MEMORY, memoryShortfall, RESERVE_MB } from "./memory.mjs";

const MB = 1024 * 1024;

test("available memory is read in whole megabytes", () => {
  assert.equal(availableMb(() => 4392 * MB + 500_000), 4392);
});

test("memory at or above the reserve has no shortfall", () => {
  assert.equal(memoryShortfall(RESERVE_MB), "");
  assert.equal(memoryShortfall(4392), "");
});

test("memory below the reserve says how much is available and how much a queue keeps free", () => {
  const reason = memoryShortfall(RESERVE_MB - 1);

  assert.ok(reason.startsWith(LOW_MEMORY));
  assert.match(reason, new RegExp(`${RESERVE_MB - 1} MB available, below the ${RESERVE_MB} MB`, "u"));
  assert.match(reason, /this tick waits for the next/u);
});

test("the reserve can be set for one question", () => {
  assert.equal(memoryShortfall(3000, 2000), "");
  assert.match(memoryShortfall(1500, 2000), /1500 MB available, below the 2000 MB/u);
});
