// The fit and review nodes of a step run read what the session before them
// wrote from a file in the run's folder (archon-home #123), so an output over
// 40,000 characters never fails the run with "Argument list too long"
// (Windows refuses a command line over 32,767 characters). Each test runs the
// node's own bash text from the workflow (testing/nodes.mjs).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { artifacts, over40k, STEP } from "./testing/long-output.mjs";
import { quoted, runNode, spilled } from "./testing/nodes.mjs";

// E1
test("the fit node decides on a 40,000-character assessment", (t) => {
  const dir = artifacts(t, "pbi");
  const reason = over40k(
    "The review found the gate still failing on the render check. ",
  );
  const assess = JSON.stringify({
    owner: "complete-pr",
    pull_request: 7,
    branch: "codex/5-x",
    finding_ids: "",
    reason,
  });
  const run = runNode({
    file: STEP,
    id: "fit",
    dir,
    substitutions: {
      "$assess.output": spilled(assess, join(dir, "assess.txt")),
      "$route.output.issue": "5",
      "$route.output.reviewed": "false",
      "$route.output.build": quoted("plan"),
      "$INPUTS.queue": quoted("merge"),
    },
  });
  assert.equal(run.status, 0, run.stderr);
  const decided = JSON.parse(run.stdout);
  assert.deepEqual([decided.owner, decided.reason], ["complete-pr", reason]);
});

// E2
test("the review node posts from a 40,000-character prep", (t) => {
  const dir = artifacts(t, "pbi");
  const summary = over40k(
    "review u is already posted at abc: APPROVE, with every finding listed. ",
  );
  const prep = JSON.stringify({ state: "exists", dir: "", head: "", summary });
  const post = (output) =>
    runNode({
      file: STEP,
      id: "review",
      dir,
      substitutions: {
        "$review-prep.output": output,
        "$pick.output.pull_request": "7",
        "$INPUTS.repository": quoted("o/r"),
      },
    });
  const run = post(spilled(prep, join(dir, "prep.txt")));
  assert.equal(run.status, 0, run.stderr);
  const posted = JSON.parse(run.stdout);
  assert.deepEqual([posted.outcome, posted.summary], ["advanced", summary]);
  const skipped = post("");
  assert.equal(skipped.status, 0, skipped.stderr);
  const { blocked } = JSON.parse(skipped.stdout);
  assert.equal(blocked, "review-pr's prep never ran");
});
