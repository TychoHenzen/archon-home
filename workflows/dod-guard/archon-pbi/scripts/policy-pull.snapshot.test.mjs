import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classify, readinessOf } from "./queue.mjs";
import { pickRoot, routeRoot } from "./route.mjs";

const evidence = JSON.parse(readFileSync(
  new URL("./fixtures/odd-assembly-85-independent-policy.json", import.meta.url),
  "utf8",
));

test("the archived Odd Assembly #85 snapshot holds both queue routes on exact #86 evidence", () => {
  const { snapshot, livePull } = evidence;
  const issueNumber = snapshot.items[0].content.number;
  const classified = classify(snapshot, { repository: snapshot.repository, flow: "spec" });
  const [candidate] = classified.groups.filter(group => group.rootIssueNumber === issueNumber);
  const verdicts = readinessOf(classified, (branch, policyNumber) => {
    assert.equal(branch, livePull.headRefName);
    assert.equal(policyNumber, livePull.number);
    return [livePull];
  });
  const verdict = verdicts.get(issueNumber);
  assert.equal(verdict.independentPolicy, true);
  assert.equal(verdict.pullRequest, livePull.number);
  assert.deepEqual(candidate.policy, {
    number: livePull.number,
    branch: livePull.headRefName,
    head: livePull.headRefOid,
    base: livePull.baseRefOid,
  });
  for (const queue of ["build", "merge"]) {
    assert.equal(pickRoot(queue, classified, { readiness: verdicts }).issue, null);
    const routed = routeRoot(queue, classified, {
      readiness: verdicts, issue: issueNumber, history: [],
    });
    assert.equal(routed.action, "stop");
    assert.equal(routed.at, "held");
    assert.equal(routed.reason, verdict.reason);
  }
});
