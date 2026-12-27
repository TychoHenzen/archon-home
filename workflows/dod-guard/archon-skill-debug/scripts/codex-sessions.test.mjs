import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { codexSessions } from "./pair.mjs";

test("the session UUID in an Archon event locates a nested Codex rollout", (t) => {
  const root = scratch(t);
  const day = join(root, "2026", "12", "27");
  mkdirSync(day, { recursive: true });
  const session = "01a2b927-5069-7e81-a8ab-8fb9dd4e7d84";
  const file = join(day, `rollout-2026-12-27T21-18-11-${session}.jsonl`);
  writeFileSync(file, "");
  writeFileSync(join(day, "other.jsonl"), "");
  assert.deepEqual([...codexSessions(root)], [[session, file]]);
});
