import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { retryCommand, retryPlan } from "./dispatch-retry.mjs";
import { retryIfDeferred } from "./dispatch-retry-launch.mjs";
import { active, dispatch, park } from "./dispatch-retry.test-support.mjs";
import { heldPark, stuckPark, waitPark } from "./parks.mjs";
import { project, REPO } from "./testing/fake-project.mjs";

// Odd #65 parked after root__settle quality refusal, no linked PR, no build
// worker; historical dispatch 2d5a4403 skipped idle while merge tick was live.
const mergeTick = active("pbi-merge-queue", 0, { id: "c6e99e0f-cc13-4f0c-bda6-913b20bee203" });
const mergeWorker = active("pbi-merge-work", 89);
const stopped = "Step root__settle of the build queue's run failed on #65: quality-pr-gate: 12 new findings";
function fixture() {
  const snapshot = project([65, "In Progress"], [89, "In Progress"], [96, "Todo"], [97, "Backlog"], [98, "Todo"]);
  const by = (number) => snapshot.issues.find((issue) => issue.number === number);
  by(65).comments = [park(8242778816, heldPark(stopped))];
  by(89).comments = [park(89, heldPark("a live merge has it"))];
  by(96).comments = [park(96, stuckPark("owner must play milestone 5"))];
  by(97).comments = [park(97, waitPark("#98", "dependency"))];
  by(98).comments = [park(98, heldPark("a linked PR may merge"))];
  snapshot.items.find(({ content }) => content.number === 98).fields.find(({ name }) =>
    name === "Linked pull requests").value = [123];
  return snapshot;
}
const argsOf = (snapshot, runs) => ({ snapshot, repository: REPO, runs, self: "dispatch", mode: "idle" });
const selected = (plan) => plan.map(({ number }) => number);
const live = [dispatch, mergeTick, mergeWorker];

test("E2: idle build with an unrelated active merge tick retries only the unlinked #65 while held", () => {
  const snapshot = fixture();
  assert.deepEqual(selected(retryPlan(argsOf(snapshot, live))), [65]);
  const item = snapshot.items.find(({ content }) => content.number === 65);
  item.fields = item.fields.filter(({ name }) => name !== "Linked pull requests");
  assert.deepEqual(selected(retryPlan(argsOf(snapshot, live))), []);
});

test("idle preview uses build snapshot, not refinement; fresh owner change aborts mutation", (t) => {
  const dir = scratch(t);
  const folder = join(dir, "dispatch", "build");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "annotated.json"), JSON.stringify(fixture()));
  let calls = 0;
  const runs = () => ++calls === 1 ? live : [...live, active("pbi-build-work", 65)];
  const execute = () => assert.fail("ownership changed, so no mutation");
  const report = retryCommand({ dir, repository: REPO, mode: "idle" }, {
    runs, perform: execute, self: () => "dispatch",
  });
  assert.equal(calls, 2);
  assert.match(report.skipped, /ownership changed/u);
});

test("idle-skip dispatch triggers maintenance, due ordinary tick and dry run do not", () => {
  const calls = [];
  const run = (action, dry) => retryIfDeferred({ decisions: [{
    stage: "build", action, reason: "idle: no root waits for the build queue",
  }] }, { dry, dir: "once", repository: REPO, pack: "." }, (args) => calls.push(args));
  run("skip", "false");
  run("fire", "false");
  run("skip", "true");
  assert.deepEqual(calls, [{ dir: "once", repository: REPO, pack: ".", mode: "idle" }]);
});
