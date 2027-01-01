import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { planRetention, verifyAuthority, verifyRetained } from "./retention-contract.mjs";
import { pickRoot } from "./route-next.mjs";

const historicalArchive = JSON.parse(readFileSync(fileURLToPath(
  new URL("./fixtures/retention-archive.json", import.meta.url),
), "utf8"));

// Exact issue/heads from the canceled-holder case; paths are illustrative.
const request = {
  intent: "superseded", repository: "owner/repo", issue: 253, pull: 258,
  owner: "817fdfa2-33f4-4793-9557-95981be25336", head: "0455154efa326393728c2ddcf9cb7ceeaf6ece8f",
};
const oldHead = "0921842ec74b8df2d790d3e6e3ca40c911876f25";
const branch = "codex/253-m5-recovery-contextual-eva-interaction-and-visual-sui";
const path = "C:/fixture/owned-worktree";
const state = () => ({
  owner: { id: request.owner, status: "cancelled", workflow: "pbi-build-work",
    issue: "253", worktreeLive: true, envId: "env", path },
  environment: { id: "env", path },
  checkout: { path, head: oldHead, branch, linked: true, retainedExists: false, files: ["placeholder"],
    diffSha: "before", stagedSha: "empty" },
  pull: { head: request.head, remoteHead: request.head, branch, issue: 253, open: true, draft: true,
    sameRepository: true, defaultBase: true, green: true, unreviewed: true },
  comparison: { base: oldHead, mergeBase: oldHead, descendant: true }, live: false,
});

test("historical archive replay preserves the nine backups and dirty checkout evidence", () => {
  const { before, after } = historicalArchive;
  assert.equal(before.checkout, after.checkout);
  assert.equal(before.head, after.head);
  assert.equal(before.branch, "delivery-branch");
  assert.equal(after.branch, "retained-branch");
  assert.equal(after.files.length, 9);
  assert.deepEqual(after.files, before.files);
  assert.equal(new Set(after.files.map(({ alias }) => alias)).size, 9);
  assert(after.files.every(({ sha256, bytes }) => /^[a-f0-9]{64}$/u.test(sha256) && bytes > 0));
  assert.equal(before.stagedDiffSha256, after.stagedDiffSha256);
  assert.equal(before.unstagedDiffSha256, after.unstagedDiffSha256);
  assert.deepEqual(historicalArchive.checkoutBranchesAfter, ["retained-branch"]);
  assert.equal(historicalArchive.checkoutBranchesAfter.includes("delivery-branch"), false);
});

test("same holder skips and same-HEAD retention allows the normal queue to pick", () => {
  const classified = { groups: [{ rootIssueNumber: 253, kind: "in-progress", status: "In Progress",
    order: 0, openPullRequest: true }] };
  const reason = "#258 is open and has no review-pr review yet";
  const readiness = new Map([[253, { ready: true, reason }]]);
  const held = new Map([[branch, path]]);
  assert.deepEqual(pickRoot("merge", classified, { readiness, held }), {
    issue: null, reason: `#253's branch ${branch} is checked out in ${path} ` +
      "until the run there closes or that worktree is removed",
  });
  const { plan } = planRetention(request, state());
  assert.deepEqual(pickRoot("merge", classified, { readiness, held: new Map([[plan.branch, path]]) }), {
    issue: 253, reason,
  });
});

test("cancel alone, uncertain ownership, active owner, unsafe/reviewed draft and divergent head refuse", () => {
  assert.throws(() => planRetention({ ...request, intent: "unknown" }, state()), /explicit superseded/u);
  for (const [section, key, value] of [
    ["owner", "status", "paused"], ["owner", "worktreeLive", false], ["owner", "envId", "different"],
    ["environment", "path", "different"], ["checkout", "linked", false], ["checkout", "retainedExists", true],
    ["pull", "unreviewed", false], ["pull", "green", false], ["pull", "remoteHead", oldHead],
    ["comparison", "mergeBase", request.head],
  ]) {
    const s = state(); s[section][key] = value;
    assert.throws(() => planRetention(request, s));
  }
  assert.throws(() => planRetention(request, { ...state(), live: true }), /active owner/u);
});

test("authority binds all dirty evidence and post-switch verification refuses data changes", () => {
  const initial = state();
  const preview = planRetention(request, initial);
  verifyAuthority(preview, preview.authoritySha);
  const changed = state(); changed.checkout.diffSha = "changed";
  assert.throws(() => verifyAuthority(planRetention(request, changed), preview.authoritySha), /preview changed/u);
  const after = { ...initial.checkout, retainedExists: true, branch: preview.plan.branch };
  verifyRetained(initial.checkout, after, preview.plan.branch);
  assert.throws(() => verifyRetained(initial.checkout, { ...after, files: [] }, preview.plan.branch),
    /content or identity changed/u);
});
