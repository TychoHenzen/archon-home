import assert from "node:assert/strict";
import { test } from "node:test";
import { independentPolicy } from "./policy-pull.mjs";
import { policyCandidate } from "./policy-candidate.mjs";
import { readiness } from "./ready.mjs";
import { REPO, HEAD, BASE, BRANCH, snapshot, pull } from "./testing/policy-pull-fixture.mjs";

const candidate = policyCandidate(snapshot, 85);
const verify = (value) => independentPolicy(85, candidate, () => [value]);
const changed = (change) => {
  const copy = structuredClone(snapshot);
  change(copy);
  return policyCandidate(copy, 85);
};

test("a policy candidate requires a sole linked, same-repo open nonnumbered codex PR on main", () => {
  assert.deepEqual(candidate, { number: 86, branch: BRANCH, head: HEAD, base: BASE });
  for (const mutate of [
    s => { s.repository = "other/repo"; },
    s => { s.items[0].fields.at(-1).value = []; },
    s => { s.items[0].fields.at(-1).value.push({ repository: REPO, number: 87 }); },
    s => { s.pullRequests[0].head.repository = "fork/repo"; },
    s => { s.pullRequests[0].head.ref = "other-branch"; },
    s => { s.pullRequests[0].base.ref = "other"; },
    s => { s.pullRequests[0].state = "closed"; },
    s => { s.branches[0].openPullRequest = false; },
  ]) assert.equal(changed(mutate), null);
});

test("only sole explicitly closing, fully listed policy paths qualify; arbitrary drafts never do", () => {
  assert.equal(verify(pull).independentPolicy, true);
  for (const invalid of [
    { closingIssuesReferences: { totalCount: 2, nodes: pull.closingIssuesReferences.nodes } },
    { closingIssuesReferences: { totalCount: 1, nodes: [{ number: 87, repository: { nameWithOwner: REPO } }] } },
    { closingIssuesReferences: { totalCount: 1, nodes: [{ number: 85, repository: { nameWithOwner: "fork/repo" } }] } },
    { files: { totalCount: 3, nodes: pull.files.nodes } },
    { files: { totalCount: 1, nodes: [{ path: "scripts/quests/ae2.py", changeType: "MODIFIED" }] } },
    { files: { totalCount: 2, nodes: [
      pull.files.nodes[0], { path: "scripts/quests/ae2.py", changeType: "MODIFIED" },
    ] } },
    { files: { totalCount: 1, nodes: [{ path: "scripts/common.ps1", changeType: "RENAMED" }] } },
  ]) assert.equal(verify({ ...pull, ...invalid }), null);
  // PR #80 precedent: policy-only CI changes qualify too.
  assert.equal(verify({ ...pull, files: {
    totalCount: 1, nodes: [{ path: ".github/workflows/ci.yml", changeType: "MODIFIED" }],
  } }).independentPolicy, true);
});

test("head/base/repository races defer; canonical numeric branches still use normal review route", () => {
  for (const invalid of [
    { headRefOid: "c".repeat(40) }, { baseRefOid: "c".repeat(40) },
    { state: "CLOSED" }, { headRefName: "codex/other" }, { isCrossRepository: true },
  ]) assert.throws(() => verify({ ...pull, ...invalid }), { name: "ProjectChanged" });
  const branches = [...snapshot.branches, { name: "codex/85-x", openPullRequest: true }];
  const read = (branch, policyNumber) => {
    assert.equal(branch, "codex/85-x");
    assert.equal(policyNumber, undefined);
    return [{ number: 90, isCrossRepository: false, reviews: { nodes: [], pageInfo: { hasNextPage: false } } }];
  };
  assert.equal(readiness(85, { branches, readPulls: read, policy: candidate }).ready, true);
});
