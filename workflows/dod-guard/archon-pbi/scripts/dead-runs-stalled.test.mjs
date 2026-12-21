// #214: a save that stalls on the network must not hold the sweep of dead runs
// past its budget (time-box.mjs), and must leave no git process behind. A
// process left behind holds the worktree and, on Windows, the output of the
// test run, so each test ends what is left before it can fail.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reapLimit } from "../../archon-shared/scripts/time-box.mjs";
import { gaveUp, row, sweeper } from "./testing/dead-runs.mjs";
import { deadWorktree, keptOnGitHub, RUN, spent } from "./testing/dead-worktree.mjs";
import { alive, endHelpers, endProcess, silentRemote, stalledReceivePack } from "./testing/stalled-push.mjs";

// The sweep's first time. The git calls before the push, and the start of what
// the push runs, take as long as the machine takes, so no fixed time is sure to
// reach the stalled end. A sweep that ran out of time before its push got there
// shows nothing about the push, so the run is tried again with twice the time.
const FIRST_BUDGET = 12_000;
// A push that has not got there in 384 s is stuck, and no slow start.
const LAST_BUDGET = FIRST_BUDGET * 32;
const RAN_OUT = /it ran past the time|ETIMEDOUT/u;

// The queues give up on ending a push's helpers after 15 s. A loaded machine can
// take 2 minutes to start the PowerShell that ends them, and these tests check
// that none is left, so they wait longer.
reapLimit.ms = 180_000;

// Sweeps the dead run, which has 3 unsaved files, and returns the line the sweep logged for it.
function sweepStalled(t, worktree, budget) {
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  sweeping.sweep({ budget });
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  return sweeping.logged.at(-1);
}

async function inEnoughTime(attempt) {
  for (let budget = FIRST_BUDGET; ; budget *= 2) {
    const tried = await attempt(budget);
    if (tried.reached || !RAN_OUT.test(tried.said) || budget >= LAST_BUDGET) {
      return tried;
    }
  }
}

const LOST = /, so 3 unsaved files are lost with the worktree: a\.txt, b\.txt, new\.txt\n$/u;

test("Keeps: a save that stalls on the push ends in the sweep's time, and the run is still abandoned", async (t) => {
  // Git gives up on the stalled transfer itself, so a sweep that ran out of time never got that far.
  const { said, origin, left } = await inEnoughTime(async (budget) => {
    const { repo, origin, worktree } = deadWorktree(t);
    const port = await silentRemote(t, repo);
    let said = "";
    let left = [];
    try {
      said = sweepStalled(t, worktree, budget);
    } finally {
      left = endHelpers(port);
    }
    return { said, origin, left };
  });
  assert.deepEqual(keptOnGitHub(origin), []);
  assert.match(said, /was abandoned; its edits could not be saved \(git push .* failed: .*Operation too slow/u);
  assert.match(said, LOST);
  assert.deepEqual(left, [], "the stalled push left git helpers running");
});

test("Keeps: a push that only the timeout can end stops at the sweep's time, with nothing left running", async (t) => {
  let pid = 0;
  try {
    const { said, origin } = await inEnoughTime((budget) => {
      const { repo, origin, worktree } = deadWorktree(t);
      // The program outlasts the sweep's time, so only the sweep's timeout can end the push before it exits.
      const started = stalledReceivePack(t, repo, budget + 30_000);
      const said = sweepStalled(t, worktree, budget);
      pid = started();
      return { said, origin, reached: pid > 0 };
    });
    assert.ok(pid > 0, "the push never reached the program that stalls");
    assert.equal(alive(pid), false, `process ${pid} outlived the push that started it`);
    assert.deepEqual(keptOnGitHub(origin), []);
    assert.match(said, /was abandoned; its edits could not be saved \(git push .* failed: it ran past the time/u);
    assert.match(said, LOST);
  } finally {
    endProcess(pid);
  }
});
