// #214: a save that stalls on the network must not hold the sweep of dead runs
// past its budget (time-box.mjs).
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { gaveUp, row, sweeper } from "./testing/dead-runs.mjs";
import { deadWorktree, keptOnGitHub, RUN, spent } from "./testing/dead-worktree.mjs";

test("Keeps: a save that stalls on the push ends in the sweep's time, and the run is still abandoned", async (t) => {
  const { repo, origin, worktree } = deadWorktree(t);
  // A server that takes the connection and never answers it.
  const taken = new Set();
  const silent = createServer((socket) => taken.add(socket));
  await new Promise((done) => silent.listen(0, "127.0.0.1", done));
  t.after(() => {
    taken.forEach((socket) => socket.destroy());
    silent.close();
  });
  git(repo, ["remote", "set-url", "origin", `http://127.0.0.1:${silent.address().port}/gone.git`]);
  const sweeping = sweeper(t, [row(RUN, { worktree })]);
  spent(sweeping);
  const began = Date.now();
  sweeping.sweep({ budget: 4000 });
  assert.ok(Date.now() - began < 30_000, `the sweep took ${Date.now() - began} ms`);
  assert.deepEqual(sweeping.abandoned, [gaveUp(RUN)]);
  assert.deepEqual(keptOnGitHub(origin), []);
  const said = sweeping.logged.at(-1);
  assert.match(said, /was abandoned; its edits could not be saved \(git push .* failed: it ran past the time/u);
  assert.match(said, /, so 3 unsaved files are lost with the worktree: a\.txt, b\.txt, new\.txt\n$/u);
});
