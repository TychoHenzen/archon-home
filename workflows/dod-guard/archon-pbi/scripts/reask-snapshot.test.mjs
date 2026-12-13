import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { sweepSnapshot } from "./reask-tick.mjs";

// reask's own snapshot, which must not be taken while pick's is there.
const never = () => {
  throw new Error("reask took a snapshot of its own");
};

test("reask sweeps the snapshot pick saved and takes none of its own", (t) => {
  const dir = scratch(t, "pbi-sweep-");
  const picked = join(dir, "annotated.json");
  const saved = { repository: "o/r", issues: [{ number: 7, state: "open", comments: [] }], epics: [] };
  writeFileSync(picked, JSON.stringify(saved));

  assert.deepEqual(sweepSnapshot({ picked, repository: "o/r", dir: join(dir, "reask") }, { take: never }), saved);
  assert.equal(existsSync(join(dir, "reask")), false);
});

test("reask takes its own snapshot when pick left none, or left one that does not read", (t) => {
  const dir = scratch(t, "pbi-sweep-");
  const picked = join(dir, "annotated.json");
  const own = join(dir, "reask");
  const calls = [];
  const take = (args) => {
    calls.push(args);
    assert.equal(existsSync(own), true, "the folder its snapshot goes to is there");
    return { issues: [] };
  };

  assert.deepEqual(sweepSnapshot({ picked, repository: "o/r", dir: own }, { take }), { issues: [] });
  writeFileSync(picked, '{"issues": [');
  assert.deepEqual(sweepSnapshot({ picked, repository: "o/r", dir: own }, { take }), { issues: [] });
  assert.deepEqual(sweepSnapshot({ repository: "o/r", dir: own }, { take }), { issues: [] });
  assert.deepEqual(calls, Array(3).fill({ queue: "build", repository: "o/r", dir: own, apply: false }));
});
