import assert from "node:assert/strict";
import { test } from "node:test";
import { issueStates } from "./ledger-issues.mjs";
import { ghPulls } from "./open-pulls.mjs";
import { independentPolicy } from "./policy-pull.mjs";
import { policyCandidate } from "./policy-candidate.mjs";
import { classify, readinessOf } from "./queue.mjs";
import { readiness } from "./ready.mjs";
import { pickRoot, routeRoot } from "./route.mjs";
import { issue, item } from "./testing/fake-project.mjs";

const REPO = "TychoHenzen/odd-assembly";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const BRANCH = "codex/ci-bound-game-test-waits";
const snapshot = {
  repository: REPO, defaultBranch: "main",
  items: [{
    ...item(85, "In Progress", [{ repository: REPO, number: 86 }]),
    repository: REPO, content: { repository: REPO, number: 85 },
  }],
  issues: [{ ...issue(85), repository: REPO, body: "<!-- archon:spec kind=feature -->" }],
  branches: [{ name: BRANCH, openPullRequest: true }],
  pullRequests: [{
    number: 86, repository: REPO, state: "open",
    head: { repository: REPO, ref: BRANCH, sha: HEAD }, base: { ref: "main", sha: BASE },
  }],
};
const pull = {
  number: 86, state: "OPEN", headRefName: BRANCH, headRefOid: HEAD,
  isCrossRepository: false, headRepository: { nameWithOwner: REPO },
  baseRefName: "main", baseRefOid: BASE,
  closingIssuesReferences: { totalCount: 1, nodes: [{ number: 85, repository: { nameWithOwner: REPO } }] },
  files: { totalCount: 2, nodes: [
    { path: "scripts/common.ps1", changeType: "MODIFIED" },
    { path: "scripts/test-server.ps1", changeType: "MODIFIED" },
  ] },
};
const candidate = policyCandidate(snapshot, 85);
const verify = (value) => independentPolicy(85, candidate, () => [value]);
const changed = (change) => {
  const copy = structuredClone(snapshot);
  change(copy);
  return policyCandidate(copy, 85);
};

test("the linked independent validation policy is held by both native queues and shown with its PR", () => {
  const classified = classify(snapshot, { repository: REPO, flow: "spec" });
  const calls = [];
  const gh = (_command, args) => {
    calls.push(args);
    return { status: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: pull } } }) };
  };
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
  assert.equal(readiness(85, branches, read, candidate).ready, true);
});
