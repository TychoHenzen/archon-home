// close's settleRoot on a root that its steps left in its queue: it holds
// the root quietly on one fake issue, so the queue's next run starts it
// afresh.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { settleRoot } from "./pbi-close.mjs";
import { fakeIssue, parksOn } from "./testing/fake-issue.mjs";

// Root 3 still waits in Backlog, so the refine queue's fresh route still
// sends it to refinement.
const BACKLOG = {
  groups: [
    {
      rootIssueNumber: 3,
      order: 3,
      kind: "eligible",
      status: "Backlog",
      projectStatus: "Backlog",
      reasons: [],
      unfinishedBranch: false,
      openPullRequest: false,
    },
  ],
  missingEvidence: [],
};
const queueOf = () => ({ classified: BACKLOG, verdicts: new Map() });
const DONE = { issue: 3, owner: "refine", outcome: "advanced" };

// Keeps: close parks a root that its steps left in the queue, after a step
// failed or once the run used every one of its steps.
test("close parks a root its steps left in the queue", (t) => {
  const cases = [
    [1, /^A step of the refine queue's run failed on #3 after 1 finished/u],
    [3, /^The refine queue's run used all 3 of its steps on #3, and/u],
  ];
  for (const [finished, reason] of cases) {
    const dir = scratch(t, "pbi-settle-root-");
    const route = { action: "refine", issue: 3, reason: "Backlog" };
    writeFileSync(join(dir, "route.json"), JSON.stringify(route));
    const past = Array.from({ length: finished }, () => DONE);
    const root = { queue: "refine", repository: "o/r", dir, past, number: 3 };
    const issue = fakeIssue();
    const seams = { queueOf, parks: issue.deps };
    const settled = settleRoot({ ...root, limit: null, max: 3 }, seams);
    const { code, fields } = settled;
    assert.deepEqual([code, fields.parked, fields.problem], [0, true, ""]);
    assert.match(fields.reason, reason);
    const parks = parksOn(issue).map(({ blocked }) => blocked);
    assert.equal(parks.length, 1);
    assert.ok(parks[0].includes(fields.reason), parks[0]);
  }
});
