import assert from "node:assert/strict";
import { test } from "node:test";
import { issueStates } from "./ledger-issues.mjs";
import { ghPulls } from "./open-pulls.mjs";
import { classify, readinessOf } from "./queue.mjs";
import { pickRoot, routeRoot } from "./route.mjs";
import { REPO, snapshot, pull } from "./testing/policy-pull-fixture.mjs";

function responseFor(calls) {
  const stdout = JSON.stringify({ data: { repository: { pullRequest: pull } } });
  return (_command, args) => {
    calls.push(args);
    return { status: 0, stdout };
  };
}

test("the linked independent validation policy is held by both native queues and shown with its PR", () => {
  const classified = classify(snapshot, { repository: REPO, flow: "spec" });
  const calls = [];
  const gh = responseFor(calls);
  const verdicts = readinessOf(classified, ghPulls(REPO, gh));
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("number=86"));
  const verdict = verdicts.get(85);
  assert.equal(verdict.independentPolicy, true);
  assert.equal(verdict.ready, false);
  for (const queue of ["build", "merge"]) {
    const picked = pickRoot(queue, classified, { readiness: verdicts });
    assert.equal(picked.issue, null);
    assert.match(picked.reason, /#86 is an independent protected validation-policy PR/u);
    const routed = routeRoot(queue, classified, { readiness: verdicts, issue: 85, history: [] });
    assert.equal(routed.action, "stop");
    assert.equal(routed.at, "held");
    assert.equal(routed.reason, verdict.reason);
  }
  const [row] = issueStates({
    groups: classified.groups, readiness: verdicts, live: [], held: new Map(),
    issues: new Map([[85, snapshot.issues[0]]]), pullRequests: snapshot.pullRequests,
  });
  assert.equal(row.pull, 86);
  assert.equal(row.queue, null);
  assert.equal(row.detail, verdict.reason);
});
