// Records a workflow posts with no HTML marker (a step plan, a refinement
// decisions comment) are refused as the owner's answer to a park, and the
// owner's real reply still releases it. Both go through the owner's token,
// so only the heading that opens the comment says a workflow wrote it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions } from "./apply.mjs";
import { parksOn } from "./issues.mjs";
import {
  commentsRoute,
  decisionsOf,
  digestOf,
  fakeRun,
  PARK,
  parkComment,
  unpark,
} from "./testing/fakes.mjs";
import { isWorkflowRecord } from "./workflow-record.mjs";

const STEP_PLAN =
  "## Step plan: task-1\n\nCommit: fix: change a (#9)\nFile: a.txt\n";
const DECISIONS =
  "## Refinement decisions\n\n1. Install timing: in the workflow.\n";

const reply = (body) => ({
  id: 3,
  author_association: "OWNER",
  created_at: "2026-11-21T00:00:00Z",
  body,
});

// Applies one answered unpark whose named answer is `body`, and returns what
// the review applied or refused with the unparks that really happened.
function answeredWith(body) {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  const run = fakeRun([commentsRoute([parkComment, reply(body)])]);
  const decisions = decisionsOf([unpark({ type: "answered", comment: 3 })]);
  const result = applyDecisions({
    run: run.fn,
    git: runGit,
    park,
    digest: digestOf(),
    decisions,
  });
  return { result, parked };
}

test("a named step plan comment is refused, and the park stays", () => {
  const { result, parked } = answeredWith(STEP_PLAN);
  assert.match(result.refused[0].reason, /workflow record/u);
  assert.equal(result.applied.length, 0);
  assert.deepEqual(parked, []);
});

test("a named refinement decisions comment is refused too", () => {
  const { result, parked } = answeredWith(DECISIONS);
  assert.match(result.refused[0].reason, /workflow record/u);
  assert.equal(result.applied.length, 0);
  assert.deepEqual(parked, []);
});

test("the owner's reply after the park still releases it", () => {
  const { result, parked } = answeredWith("Q1: A, Q2: B");
  assert.equal(result.applied.length, 1);
  assert.deepEqual(parked, [{ action: "unpark", repository: "o/r", issue: 9 }]);
});

test("a reply that only mentions a heading is still the owner's answer", () => {
  assert.equal(isWorkflowRecord("Q1: A. The step plan: ship it."), false);
  assert.equal(isWorkflowRecord("Agreed.\n\n## Step plan: is fine"), false);
  const fine = answeredWith("Fine by the refinement decisions");
  assert.equal(fine.parked.length, 1);
});

test("the digest marks a step plan and a decisions comment as records", () => {
  const later = "2026-11-22T00:00:00Z";
  const at = (id, body) => ({ ...reply(body), id, created_at: later });
  const comments = [
    { ...parkComment, body: PARK("needs an answer", "the owner answers Q1") },
    at(2, STEP_PLAN),
    at(3, DECISIONS),
    at(4, "Q1: A"),
  ];
  const [park] = parksOn(comments, { repository: "o/r", issue: 9, title: "t" });
  const flags = park.after.map(({ id, record }) => [id, record]);
  assert.deepEqual(flags, [[2, true], [3, true], [4, false]]);
});

test("a marker still makes a record, with or without a heading", () => {
  const marked = "## Refinement\n\n<!-- dod-guard-refinement -->";
  assert.equal(isWorkflowRecord(marked), true);
  assert.equal(isWorkflowRecord(undefined), false);
  assert.equal(isWorkflowRecord(null), false);
});
