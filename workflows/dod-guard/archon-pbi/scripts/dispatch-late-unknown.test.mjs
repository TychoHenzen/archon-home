import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { settleFires } from "./dispatch-late.mjs";

const T1 = "2026-12-15T10:00:00.000Z";
const OLD = { at: "2026-12-14T09:00:00.000Z", run: "run-old" };
const dead = () => false;
const down = () => {
  throw new Error("archon is down");
};

function silentFire(t) {
  const dir = scratch(t);
  writeFileSync(join(dir, "stdout.txt"), "");
  return { fires: [{ stage: "review", at: T1, dir, pid: 1, before: OLD }], stages: { review: { at: T1, run: null } } };
}

test("Keeps: a silent fire whose run could not be looked for stays in the record with its folder", (t) => {
  const state = silentFire(t);
  const settled = settleFires(state, { alive: dead, started: down, now: 5 });
  assert.deepEqual(settled.state, state);
  assert.deepEqual(settled.late, []);
  assert.deepEqual(settled.ended, []);
});

test("the next dispatch looks again, and a run it finds is the fire's", (t) => {
  const state = silentFire(t);
  const first = settleFires(state, { alive: dead, started: down, now: 5 });
  const found = settleFires(first.state, { alive: dead, started: () => "r9", now: 6 });
  assert.deepEqual(found.state, { stages: { review: { at: T1, run: "r9" } } });
  assert.deepEqual(found.ended, [state.fires[0].dir]);
});

test("a fire that printed an error is refused whether or not the runs can be listed", (t) => {
  const state = silentFire(t);
  writeFileSync(join(state.fires[0].dir, "stderr.txt"), "boom");
  const settled = settleFires(state, { alive: dead, started: () => assert.fail("looked for a run"), now: 5 });
  assert.equal(settled.late[0].status, "refused");
});
