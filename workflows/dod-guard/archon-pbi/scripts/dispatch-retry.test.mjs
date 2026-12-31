import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { retryCommand, retryPlan } from "./dispatch-retry.mjs";
import { retryNote, stuckPark } from "./parks.mjs";
import { sweep } from "./reask.mjs";
import { REPO } from "./testing/fake-project.mjs";
import {
  active, adviceId, dispatch, fixture, owner, park, parkId, reason, refiner,
} from "./dispatch-retry.test-support.mjs";
import { PACK, NOW, bind, layout } from "./dispatch-test-support.mjs";
import { planCommand } from "./dispatch.mjs";

const planned = (runs) => retryPlan({
  snapshot: fixture(), repository: REPO, runs: [dispatch, ...runs], self: "dispatch",
});

test("E1: busy #250 cannot strand unrelated #254; only its complete first retry is executed", (t) => {
  const dir = scratch(t);
  const folder = join(dir, "dispatch", "refine");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "annotated.json"), JSON.stringify(fixture()));
  const calls = [];
  const perform = (args) => sweep(args, {
    now: () => 0,
    park: (request) => { calls.push(["park", request]); return { ok: true }; },
    note: (repository, number, body) => calls.push(["note", repository, number, body]),
    drop: (repository, id) => calls.push(["drop", repository, id]),
  });
  const report = retryCommand({ dir, repository: REPO }, {
    runs: () => [dispatch, owner, refiner], perform, self: () => "dispatch",
  });
  assert.deepEqual(report.retried, [254]);
  assert.deepEqual(report.problems, []);
  assert.deepEqual(calls, [
    ["park", { action: "unpark", repository: REPO, issue: 254 }],
    ["note", REPO, 254, retryNote(reason)], ["drop", REPO, adviceId],
  ]);
  assert.deepEqual(planned([owner, refiner]), [{ number: 254, parkId, act: "retry", reason, adviceIds: [adviceId] }]);
});

test("no competing sweep, unknown worker, or inactive build lane; true waits, questions and stuck parks stay", () => {
  assert.deepEqual(planned([owner, refiner, active("pbi-build-queue", 0)]), []);
  assert.deepEqual(planned([owner, refiner, active("pbi-refine-queue", 0)]), []);
  assert.deepEqual(planned([owner, refiner, active("pbi-ask", "unknown")]), []);
  assert.deepEqual(planned([owner, refiner, active("pbi-dispatch", 0, { active_nodes: ["plan"] })]), []);
  assert.deepEqual(planned([owner, refiner, active("pbi-refine-work", "unknown")]), []);
  assert.deepEqual(planned([refiner]), []);
  assert.deepEqual(retryPlan({ snapshot: fixture(), repository: REPO, runs: [owner, refiner], self: "dispatch" }), []);
});

test("no incomplete preview or synthetic second read", (t) => {
  const dir = scratch(t);
  const fail = () => assert.fail("no owner listing or mutation without a fresh snapshot");
  assert.match(retryCommand({ dir, repository: REPO }, { runs: fail, perform: fail }).skipped, /no fresh/u);
});

// Busy build remains unstarted, but a separate maintenance call can run; dry
// runs retain their no-write contract even with the same busy result.
test("busy build calls independent maintenance without starting another build", (t) => {
  const { triggers, state, dir } = layout(t);
  bind(triggers, "o-build", "pbi-build-queue");
  const preview = (stage) => ({
    state: stage.name === "build" ? "busy" : "preview", issue: 8, reason: "worker active",
  });
  const calls = [];
  const retry = (args) => calls.push(args);
  const seams = { triggers, state, now: NOW, pack: PACK, preview, retry };
  const out = JSON.parse(planCommand({ dir, repository: REPO }, seams));
  assert.deepEqual(out.fire, ["merge"]);
  assert.deepEqual(calls, [{ dir, repository: REPO, pack: PACK, mode: "busy" }]);
  planCommand({ dir, repository: REPO, "dry-run": "true" }, seams);
  assert.equal(calls.length, 1);
});

test("the first retry is not repeated on a fresh snapshot with its native note or later stuck park", () => {
  const snapshot = fixture();
  const issue = snapshot.issues.find(({ number }) => number === 254);
  issue.comments = [{ id: 100, body: retryNote(reason), author_association: "OWNER" }];
  const args = { snapshot, repository: REPO, runs: [dispatch, owner, refiner], self: "dispatch" };
  assert.deepEqual(retryPlan(args), []);
  issue.comments.push(park(101, stuckPark("next attempt failed")));
  assert.deepEqual(retryPlan(args), []);
});
