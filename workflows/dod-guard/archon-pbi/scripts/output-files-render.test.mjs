// The render finish node reads the render sessions' output from a file in the
// run's folder (archon-home #123), so an output over 40,000 characters never
// fails the run with "Argument list too long" (Windows refuses a command line
// over 32,767 characters). The tests run the node's own bash text from the
// workflow (testing/nodes.mjs), the second with a fake gh (testing/fake-gh).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { commentOf } from "./render.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { over40k } from "./testing/long-output.mjs";
import { renderFrames, renderRun } from "./testing/render-run.mjs";

// E6
test("render finish answers from 40,000 characters of sessions", (t) => {
  const { finish } = renderRun(t);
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
  const summary = over40k("The show session rendered every shot. ");
  const looked = finish({
    show: { outcome: "advanced", summary },
    look: { examples: [], summary },
  });
  assert.equal(looked.outcome, "blocked");
  const why = "The show session never rendered any frames.";
  assert.equal(looked.blocked, `#7's render check stopped: ${why}`);
});

// E6, through to the comment on the issue
test("render finish posts its verdict from long sessions", (t) => {
  const { folder, state, finish } = renderRun(t);
  renderFrames(folder);
  const gh = fakeGh(folder);
  const summary = over40k("The show session rendered every shot. ");
  const reason = "The long verdict is on screen in the start shot.";
  const shown = { id: "E1", verdict: "shown", shots: ["start"], reason };
  const done = finish(
    {
      show: { outcome: "advanced", summary },
      look: { examples: [shown], summary },
    },
    gh.env,
  );
  assert.deepEqual(
    [done.outcome, done.summary],
    ["ready", "The rendered frames show E1. The verdict is on #7."],
  );
  const [call, ...others] = gh.calls();
  assert.equal(others.length, 0, "the verdict is commented once");
  const file = join(folder, "comment.md");
  const args = ["issue", "comment", "7", "--repo", "o/r", "--body-file", file];
  assert.deepEqual(call.args, args);
  const { base, head, branch } = state;
  const verdict = { passed: true, problems: [], results: [shown] };
  const text = commentOf({ verdict, dir: folder, base, head, branch });
  assert.equal(call.files["--body-file"], `${text}\n`);
});
