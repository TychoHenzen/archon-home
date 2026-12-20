import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { forgetFires, readLateAnswer, settleFires, startBefore, withFire } from "./dispatch-late.mjs";

const T1 = "2026-12-15T10:00:00.000Z";
const T2 = "2026-12-15T11:00:00.000Z";
const OLD = { at: "2026-12-14T09:00:00.000Z", run: "run-old" };
const dead = () => false;
const answers = (byDir) => (fire) => byDir[fire.dir];
const admitted = (run) => ({ status: "admitted", run, reason: "" });
const refused = { status: "refused", run: null, reason: "capacity" };

test("readLateAnswer reads the receipt, the stderr of a fire that printed none, and a folder that is gone", (t) => {
  const dir = scratch(t);
  const receipt = { outcome: "matched", bindings: [{ status: "complete", requestStatus: "queued" }] };
  writeFileSync(join(dir, "stdout.txt"), JSON.stringify(receipt));
  assert.equal(readLateAnswer({ dir }).status, "queued");
  writeFileSync(join(dir, "stdout.txt"), "");
  writeFileSync(join(dir, "stderr.txt"), "boom\nmore");
  assert.match(readLateAnswer({ dir }).reason, /failed: boom$/u);
  assert.match(readLateAnswer({ dir: join(dir, "gone") }).reason, /output was gone/u);
});

test("withFire adds a fire only when Archon has not answered, with the start before it", () => {
  const state = { stages: { review: OLD } };
  assert.deepEqual(withFire(state, { stage: "review", at: T1 }), []);
  const fires = withFire(state, { stage: "review", at: T1, pending: { dir: "d1", pid: 7 } });
  assert.deepEqual(fires, [{ stage: "review", at: T1, dir: "d1", pid: 7, before: OLD }]);
  const second = { stages: { review: { at: T1, run: null } }, fires };
  assert.deepEqual(startBefore(second, "review"), OLD);
  assert.deepEqual(startBefore(second, "other"), undefined);
});

test("a fire whose process is alive is left alone", () => {
  const fires = [{ stage: "review", at: T1, dir: "d", pid: 1, before: OLD }];
  const state = { stages: { review: { at: T1, run: null } }, fires };
  const settled = settleFires(state, { alive: () => true, read: () => assert.fail("read a live fire") });
  assert.deepEqual(settled, { state, late: [], ended: [] });
});

test("a refused fire puts its stage back to the start before it, or to none", () => {
  const read = answers({ d: refused });
  const fires = [{ stage: "review", at: T1, dir: "d", pid: 1, before: OLD }];
  const stages = { review: { at: T1, run: null }, other: { at: T1 } };
  const back = settleFires({ stages, fires }, { alive: dead, read });
  assert.deepEqual(back.state, { stages: { review: OLD, other: { at: T1 } } });
  assert.deepEqual(back.late, [{ stage: "review", at: T1, status: "refused", run: null, reason: "capacity" }]);
  assert.deepEqual(back.ended, ["d"]);
  const none = settleFires({ stages, fires: [{ ...fires[0], before: undefined }] }, { alive: dead, read });
  assert.deepEqual(none.state.stages, { other: { at: T1 } });
});

test("an admitted fire keeps its start and gives it the run Archon named", () => {
  const fires = [{ stage: "review", at: T1, dir: "d", pid: 1, before: OLD }];
  const stages = { review: { at: T1, run: null } };
  const settled = settleFires({ stages, fires }, { alive: dead, read: answers({ d: admitted("r5") }) });
  assert.deepEqual(settled.state, { stages: { review: { at: T1, run: "r5" } } });
});

test("with two fires of one stage, the older answer never undoes the newer start", () => {
  const first = { stage: "review", at: T1, dir: "d1", pid: 1, before: OLD };
  const second = { stage: "review", at: T2, dir: "d2", pid: 2, before: OLD };
  const stages = { review: { at: T2, run: null } };
  const both = { stages, fires: [first, second] };
  const refusedFirst = settleFires(both, { alive: (pid) => pid === 2, read: answers({ d1: refused }) });
  assert.deepEqual(refusedFirst.state, { stages, fires: [second] });
  const later = settleFires(refusedFirst.state, { alive: dead, read: answers({ d2: refused }) });
  assert.deepEqual(later.state, { stages: { review: OLD } });
  // The older fire is admitted, so the newer one refused goes back to it.
  const read = answers({ d1: admitted("r1"), d2: refused });
  const bothEnded = settleFires(both, { alive: dead, read });
  assert.deepEqual(bothEnded.state, { stages: { review: { at: T1, run: "r1" } } });
  // The newer one refused first leaves the older one, still preparing, as the start.
  const newerFirst = settleFires(both, { alive: (pid) => pid === 1, read: answers({ d2: refused }) });
  assert.deepEqual(newerFirst.state, { stages: { review: { at: T1, run: null } }, fires: [first] });
});

test("forgetFires deletes the folders and tolerates ones that are gone", (t) => {
  const root = scratch(t);
  const dir = join(root, "fire-1");
  mkdirSync(dir);
  writeFileSync(join(dir, "stdout.txt"), "x");
  forgetFires([dir, join(root, "never-was")]);
  assert.equal(existsSync(dir), false);
});

test("readLateAnswer marks a fire that printed nothing at all as silent, and no other", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "stdout.txt"), "");
  assert.equal(readLateAnswer({ dir }).silent, true);
  writeFileSync(join(dir, "stderr.txt"), "boom");
  assert.equal(readLateAnswer({ dir }).silent, false);
  writeFileSync(join(dir, "stdout.txt"), JSON.stringify({ outcome: "no_match" }));
  assert.equal(readLateAnswer({ dir }).silent, false);
  assert.equal(readLateAnswer({ dir: join(dir, "gone") }).silent, undefined);
});

test("E1: an ended fire that printed nothing, with a run of the stage started after it, keeps its start", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "stdout.txt"), "");
  const fires = [{ stage: "review", at: T1, dir, pid: 1, before: OLD }];
  const stages = { review: { at: T1, run: null } };
  const asked = [];
  const started = (fire, now) => (asked.push([fire.stage, fire.at, now]), "r9");
  const settled = settleFires({ stages, fires }, { alive: dead, started, now: 5 });
  assert.deepEqual(asked, [["review", T1, 5]]);
  assert.deepEqual(settled.state, { stages: { review: { at: T1, run: "r9" } } });
  assert.deepEqual(settled.late, [{ stage: "review", at: T1, status: "admitted", run: "r9", reason: "" }]);
});

test("an ended fire that printed nothing, with no run after it, is refused and its stage goes back", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "stdout.txt"), "");
  const fires = [{ stage: "review", at: T1, dir, pid: 1, before: OLD }];
  const settled = settleFires({ stages: { review: { at: T1, run: null } }, fires }, { alive: dead, started: () => null });
  assert.deepEqual(settled.state, { stages: { review: OLD } });
  assert.equal(settled.late[0].status, "refused");
  assert.match(settled.late[0].reason, /it printed nothing$/u);
});
