// Both quick-pbi settles read the session's result from a file in the run's
// folder (archon-home #123), so a result over 40,000 characters never fails
// the round with "Argument list too long" (Windows refuses a command line over
// 32,767 characters). The test runs each node's own bash text from its
// workflow (testing/nodes.mjs).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  artifacts,
  INTERVIEW,
  over40k,
  REFINE,
} from "./testing/long-output.mjs";
import { runNode, spilled } from "./testing/nodes.mjs";

const PBI =
  "# Add dark mode\n\n## Idea\n\nA dark theme.\n\n## Context\n\n" +
  "### Request\n\n> dark mode\n";

// E7
test("both quick-pbi settles settle a 40,000-character result", (t) => {
  const dir = artifacts(t, "quick-pbi");
  const summary = over40k(
    "The pass researched the repository and wrote everything down. ",
  );
  const output = JSON.stringify({
    state: "done",
    questions: "",
    blocked: "",
    unblocks_when: "",
    summary,
  });
  writeFileSync(join(dir, "quick-pbi", "pbi.md"), PBI);
  const settle = (file, session) => {
    const substitutions = {
      "$round.output.final": "false",
      [`$${session}.output`]: spilled(output, join(dir, `${session}.txt`)),
    };
    const run = runNode({ file, id: "settle", dir, substitutions });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const interview = settle(INTERVIEW, "interview");
  assert.deepEqual([interview.state, interview.summary], ["done", summary]);
  const refine = settle(REFINE, "refine");
  assert.deepEqual([refine.state, refine.summary], ["done", summary]);
});
