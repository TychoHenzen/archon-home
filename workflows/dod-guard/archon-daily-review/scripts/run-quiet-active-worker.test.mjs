import assert from "node:assert/strict";
import { test } from "node:test";
import { git, initRepo } from "../../archon-shared/scripts/testing.mjs";
import { BUILD, rowOf } from "./testing/quiet-bindings.mjs";
import { run } from "./testing/runs.mjs";
import { digestOver } from "./testing/window-digest.mjs";

test("E1: a live queue worker explains an old queue start and is identified in its row", (t) => {
  const cwd = initRepo(t, "quiet-worker-project-");
  git(cwd, ["remote", "add", "origin", "https://github.com/o/r.git"]);
  const projects = [{ id: "p-or", kind: "repo", key: "o/r" }];
  const lastQueueStart = run({
    workflow: "pbi-build-queue",
    binding: BUILD.id,
    at: "2027-01-01T08:25:00Z",
  });
  const worker = run({
    id: "19e87e99-1c61-40a3-80fd-c7178e171c63",
    workflow: "pbi-build-work",
    status: "running",
    binding: null,
    at: "2027-01-01T13:00:00Z",
  });
  const { digest } = digestOver(t, [lastQueueStart], {
    now: Date.parse("2027-01-01T13:23:00Z"),
    hours: 24,
    live: [worker],
    bindings: [{ ...BUILD, cwd }],
    projects,
  });

  const build = rowOf(digest, BUILD.id);
  assert.equal(build.lastStartedAt, "2027-01-01T08:25:00Z");
  assert.equal(build.stopped, false);
  assert.deepEqual(build.activeWorkers, [
    { id: "19e87e99-1c61-40a3-80fd-c7178e171c63", status: "running", startedAt: "2027-01-01T13:00:00Z" },
  ]);
});
