// #214: a save that stalls on the network must not hold the sweep of dead runs
// past its budget (time-box.mjs), and must leave no git process behind. A
// process left behind holds the worktree and, on Windows, the output of the
// test run, so each test ends what is left before it can fail.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gaveUp, row, sweeper } from "./testing/dead-runs.mjs";
import { deadWorktree, keptOnGitHub, RUN, spent } from "./testing/dead-worktree.mjs";
import { alive, endHelpers, endProcess, silentRemote, stalledReceivePack } from "./testing/stalled-push.mjs";

// The sweep's time. The git calls before the push take seconds on a slow
// Windows machine, so a shorter one could end before the push starts.
const BUDGET = 12_000;
const LIMIT = 30_000;

// Sweeps the dead run, which has 3 unsaved files, and checks the sweep ended.
function sweepStalled(t, worktree) {
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  const began = Date.now();
  sweeping.sweep({ budget: BUDGET });
  assert.ok(Date.now() - began < LIMIT, `the sweep took ${Date.now() - began} ms`);
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  return sweeping;
}

const LOST = /, so 3 unsaved files are lost with the worktree: a\.txt, b\.txt, new\.txt\n$/u;

test("Keeps: a save that stalls on the push ends in the sweep's time, and the run is still abandoned", async (t) => {
  const { repo, origin, worktree } = deadWorktree(t);
  const port = await silentRemote(t, repo);
  let left = [];
  try {
    const said = sweepStalled(t, worktree).logged.at(-1);
    assert.deepEqual(keptOnGitHub(origin), []);
    // Git gives up on the stalled transfer itself, so nothing needs killing.
    assert.match(said, /was abandoned; its edits could not be saved \(git push .* failed: .*Operation too slow/u);
    assert.match(said, LOST);
  } finally {
    left = endHelpers(port);
  }
  assert.deepEqual(left, [], "the stalled push left git helpers running");
});

test("Keeps: a push that only the timeout can end stops at the sweep's time, with nothing left running", (t) => {
  const { repo, origin, worktree } = deadWorktree(t);
  const started = stalledReceivePack(t, repo);
  try {
    const said = sweepStalled(t, worktree).logged.at(-1);
    assert.ok(started() > 0, "the push never reached the program that stalls");
    assert.equal(alive(started()), false, `process ${started()} outlived the push that started it`);
    assert.deepEqual(keptOnGitHub(origin), []);
    assert.match(said, /was abandoned; its edits could not be saved \(git push .* failed: it ran past the time/u);
    assert.match(said, LOST);
  } finally {
    endProcess(started());
  }
});
