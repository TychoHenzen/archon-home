// The render finish node reads the render sessions' output from a file in the
// run's folder (archon-home #123), so an output over 40,000 characters never
// fails the run with "Argument list too long" (Windows refuses a command line
// over 32,767 characters). The test runs the node's own bash text from the
// workflow (testing/nodes.mjs).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  commitAll,
  git,
  initRepo,
} from "../../archon-shared/scripts/testing.mjs";
import { artifacts, over40k, STEP } from "./testing/long-output.mjs";
import { runNode, spilled } from "./testing/nodes.mjs";

// E6
test("render finish answers from 40,000 characters of sessions", (t) => {
  const repo = initRepo(t, "node-render-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const dir = artifacts(t, "pbi/render/7");
  const state = {
    issue: 7,
    repository: "o/r",
    repo,
    head: git(repo, ["rev-parse", "HEAD"]),
    baseDir: join(dir, "base"),
    toolDir: join(dir, "tool"),
    examples: [],
  };
  const stateFile = join(dir, "pbi", "render", "7", "state.json");
  writeFileSync(stateFile, JSON.stringify(state));
  const finish = (sessions) => {
    const gated = JSON.stringify({ gate: "ready", ...sessions });
    const run = runNode({
      file: STEP,
      id: "render-finish",
      dir,
      cwd: repo,
      substitutions: {
        "$look-result.output": spilled(gated, join(dir, "sessions.txt")),
        "$pick.output.issue": "7",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const blocked = over40k(
    "The game would not start on the base, so no frame was rendered. ",
  );
  const show = { outcome: "blocked", blocked, unblocks_when: "Fix the start." };
  const stopped = finish({ show: { ...show, summary: "s" }, look: null });
  assert.deepEqual(
    [stopped.outcome, stopped.blocked, stopped.unblocks_when],
    ["blocked", blocked, "Fix the start."],
  );
  // The sessions are read whole, and the check goes on to the frames, which
  // this run never rendered.
  const summary = over40k(
    "The show session rendered every shot of every example. ",
  );
  const looked = finish({
    show: { outcome: "advanced", summary },
    look: { examples: [], summary },
  });
  assert.equal(looked.outcome, "blocked");
  const why = "The show session never rendered any frames.";
  assert.equal(looked.blocked, `#7's render check stopped: ${why}`);
});
