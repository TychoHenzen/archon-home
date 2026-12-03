import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { classify } from "./queue.mjs";
import { pickRoot, routeRoot } from "./route.mjs";
import {
  approvalQuestion,
  approvalRecord,
  approved,
  criteriaOf,
  examplesHash,
  examplesOf,
  flowOf,
  isApprovalQuestion,
  rootFlow,
  specKind,
  testFirst,
} from "./spec.mjs";

const { renderRefineRequest } = await importDodGuard("lib", "refine-request-record.mjs");

const REPO = "o/r";
const EXAMPLES = "## Examples\n\n### E1: total\n\n- Observe: the box shows 12\n- Source: > the total is shown (`docs/design.md:4`)\n- Why: players count";
const spec = (kind, examples = EXAMPLES) =>
  `<!-- archon:spec kind=${kind} -->\n\n## Request\n\nShow the total.\n\n${examples}\n\n## Acceptance criteria\n\n- [ ] E1: 12 shows\n`;
const approval = (body, association = "OWNER") => ({ id: 9, body: approvalRecord(examplesHash(body)), author_association: association });

const item = (number, status) => ({
  id: `I${number}`,
  contentType: "Issue",
  repository: REPO,
  content: { number, repository: REPO },
  fields: [
    { name: "Status", value: status },
    { name: "Parent issue", value: null },
    { name: "Linked pull requests", value: [] },
  ],
});
const issue = (number, body, comments = []) => ({
  number,
  repository: REPO,
  state: "open",
  state_reason: null,
  title: `issue ${number}`,
  body,
  parent: null,
  children: [],
  blockedBy: [],
  comments,
});
const todo = (issues) => ({
  repository: REPO,
  defaultBranch: "main",
  today: "2026-12-01",
  items: issues.map(({ number }) => item(number, "Todo")),
  issues,
  pullRequests: [],
  branches: [],
});
const kinds = (snapshot, flow) =>
  classify(snapshot, { flow }).groups.map(({ rootIssueNumber, kind, status }) => [rootIssueNumber, kind, status]);

// submit-draft-pr and complete-pr treat a root with a step plan comment as
// structured, so the queue must build it from its plans too.
const STEP_PLAN = { id: 4, body: "## Step plan: task-1\n\nTier: cheap\n", author_association: "OWNER" };

// write-off #30, a chore whose only result was a frame time, spent 37
// test-first turns without a test that could fail first, so a chore takes
// the plain build even where the repository has a test-first profile.
test("classify builds a spec test first where the repository has a profile, and a chore or a spec elsewhere plainly", () => {
  const snapshot = todo([
    issue(5, spec("feature")),
    issue(6, "## Request\n\nShow the total."),
    issue(7, spec("chore")),
    issue(8, spec("bug"), [STEP_PLAN]),
  ]);
  const builds = (repository) =>
    classify(snapshot, { flow: "spec", repository }).groups.map(({ rootIssueNumber, build }) => [rootIssueNumber, build]);
  assert.deepEqual(builds("TychoHenzen/write-off"), [
    [5, "tdd"],
    [6, "plan"],
    [7, "plain"],
    [8, "plan"],
  ]);
  assert.deepEqual(builds(REPO), [
    [5, "plain"],
    [6, "plan"],
    [7, "plain"],
    [8, "plan"],
  ]);
});

// complete-pr's ordinary path delivers one issue with no sub-issues, so the
// queue gives a root with sub-issues the plan path, which delivers them
// together.
test("a spec root with sub-issues keeps the plan build and flow", () => {
  const body = spec("feature");
  const root = { ...issue(5, body, [approval(body)]), children: [{ repository: REPO, number: 9 }] };
  const child = { ...issue(9, "## Request\n\nShow the subtotal."), parent: { repository: REPO, number: 5 } };
  const snapshot = todo([root, child]);
  snapshot.items[1].fields[1].value = { repository: REPO, number: 5 };
  const groups = classify(snapshot, { flow: "spec", repository: "TychoHenzen/write-off" }).groups;
  assert.deepEqual(
    groups.map(({ rootIssueNumber, build, flow }) => [rootIssueNumber, build, flow]),
    [[5, "plan", "plan"]],
  );
});

// Write-off #65 on 2026-12-03: its test-first build stopped, refinement made
// it a chore and moved it back to Todo, and its pushed branch then held it.
// The check for "held only by its own branch" read the raw classifier, which
// faults every spec body for plan records it never has, so no queue took #65
// and every other Todo root waited behind its branch.
test("a spec root held only by its own branch is build work, read by the spec rules", () => {
  const branches = [{ name: "codex/5-total", openPullRequest: false }];
  const chore = classify({ ...todo([issue(5, spec("chore")), issue(6, spec("chore"))]), branches }, { flow: "spec", repository: REPO });
  assert.deepEqual(
    chore.groups.map(({ rootIssueNumber, kind, build, unfinishedTodo }) => [rootIssueNumber, kind, build, unfinishedTodo]),
    [
      [5, "hold", "plain", true],
      [6, "eligible", "plain", false],
    ],
  );
  assert.equal(pickRoot("build", chore, new Map()).issue, 5);
  const routed = routeRoot("build", chore, new Map(), [], 5);
  assert.deepEqual([routed.action, routed.reason], ["next-ticket", "Todo, with its branch already pushed, a spec built by the plain build"]);

  // A feature still waits for the owner's approval of its examples first.
  const body = spec("feature");
  const feature = (comments) =>
    classify({ ...todo([issue(5, body, comments)]), branches }, { flow: "spec", repository: "TychoHenzen/write-off" });
  const unapproved = feature([]);
  assert.equal(unapproved.groups[0].unfinishedTodo, false);
  assert.equal(pickRoot("build", unapproved, new Map()).issue, null);
  const approvedFeature = feature([approval(body)]);
  assert.deepEqual([approvedFeature.groups[0].build, approvedFeature.groups[0].unfinishedTodo], ["tdd", true]);
  assert.equal(pickRoot("build", approvedFeature, new Map()).issue, 5);
});

test("a root with step plans keeps the plan flow in a spec queue, and every other root takes the queue's", () => {
  const snapshot = todo([issue(5, spec("feature")), issue(6, "## Request\n\nShow the total."), issue(7, spec("chore")), issue(8, spec("chore"), [STEP_PLAN])]);
  const flows = (flow) => classify(snapshot, { flow }).groups.map(({ rootIssueNumber, flow: own }) => [rootIssueNumber, own]);
  assert.deepEqual(flows("spec"), [
    [5, "spec"],
    [6, "spec"],
    [7, "spec"],
    [8, "plan"],
  ]);
  assert.deepEqual(flows("plan"), [
    [5, "plan"],
    [6, "plan"],
    [7, "plan"],
    [8, "plan"],
  ]);
  assert.deepEqual([rootFlow("", false), rootFlow("spec", false), rootFlow("spec", true)], ["plan", "spec", "plan"]);
});

test("criteriaOf reads every checkbox under ## Acceptance criteria, as complete-pr does", () => {
  const body = "## Acceptance criteria\n\n- [ ] E1: 12 shows\n- [x] Keeps: the old total\n\n```\n- [ ] an example\n```\n\n## Out of scope\n\n- [ ] not this";
  assert.deepEqual(criteriaOf(body), ["E1: 12 shows", "Keeps: the old total"]);
  assert.deepEqual(criteriaOf("## Goal\n\nx"), []);
});

test("testFirst takes every marked kind but a chore", () => {
  assert.equal(testFirst(spec("feature")), true);
  assert.equal(testFirst(spec("bug")), true);
  assert.equal(testFirst(spec("featur")), true, "a misspelled kind still waits for approval");
  assert.equal(testFirst(spec("chore")), false);
  assert.equal(testFirst("## Request\n\nx"), false);
});

test("flowOf takes plan for an unset flow and refuses any other value", () => {
  assert.equal(flowOf(undefined), "plan");
  assert.equal(flowOf(""), "plan");
  assert.equal(flowOf("spec"), "spec");
  assert.throws(() => flowOf("$INPUTS.flow"), /flow must be plan or spec/u);
});

test("specKind reads the marker, and a body without one is no spec", () => {
  assert.equal(specKind(spec("chore")), "chore");
  assert.equal(specKind("## Outcome\n\nx"), null);
});

test("examplesOf ends at the next section and ignores line endings", () => {
  const body = spec("feature");
  assert.equal(examplesOf(body), EXAMPLES);
  assert.equal(examplesOf(body.replace(/\n/gu, "\r\n")), EXAMPLES);
  assert.equal(examplesOf("## Request\n\nx"), "");
});

test("an approval counts only for the examples it names, from a trusted author", () => {
  const body = spec("feature");
  assert.equal(approved({ body, comments: [approval(body)] }), true);
  assert.equal(approved({ body, comments: [approval(body, "NONE")] }), false);
  const edited = spec("feature", `${EXAMPLES}\n\n### E2: more`);
  assert.equal(approved({ body: edited, comments: [approval(body)] }), false);
  assert.throws(() => approvalRecord("abc"), /hash of the examples shown/u);
});

test("the approval question is known by its text alone", () => {
  assert.equal(isApprovalQuestion(approvalQuestion(5)), true);
  assert.equal(isApprovalQuestion("Should the rename keep the old name?"), false);
});

test("the plan flow reads a spec body as unrefined, as it always did", () => {
  const snapshot = todo([issue(1, spec("chore"))]);
  assert.deepEqual(kinds(snapshot, "plan"), [[1, "needs-refinement", null]]);
});

test("the spec flow takes a chore and an approved spec for build, and holds a spec with no criteria", () => {
  const feature = spec("feature");
  const unchecked = feature.replace(/## Acceptance criteria[\s\S]*$/u, "");
  const snapshot = todo([issue(1, spec("chore")), issue(2, feature, [approval(feature)]), issue(3, unchecked, [approval(unchecked)])]);
  assert.deepEqual(kinds(snapshot, "spec"), [
    [1, "eligible", "Todo"],
    [2, "eligible", "Todo"],
    [3, "needs-refinement", null],
  ]);
  const held = classify(snapshot, { flow: "spec" }).groups[2];
  assert.deepEqual(held.reasons, ["issue #3 has no checkbox under ## Acceptance criteria for a build to deliver"]);
});

test("a quoted request's own headings never read as the spec's sections", () => {
  const old = "## Outcome\n\nx\n\n## Examples\n\nold\n\n## Implementation notes\n\n- discovery-triage: none";
  const quoted = old
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const body = `<!-- archon:spec kind=feature -->\n\n## Request\n\n${quoted}\n\n${EXAMPLES}\n\n## Acceptance criteria\n\n- [ ] E1: 12 shows\n`;
  assert.equal(examplesOf(body), EXAMPLES);
  assert.deepEqual(kinds(todo([issue(1, body, [approval(body)])]), "spec"), [[1, "eligible", "Todo"]]);
});

test("the spec flow holds an unapproved spec, and keeps every other refinement reason", () => {
  const request = { id: 8, body: renderRefineRequest({ reason: "E1 is wrong" }), author_association: "OWNER" };
  const snapshot = todo([issue(1, spec("bug")), issue(2, spec("chore"), [request]), issue(3, "")]);
  const groups = classify(snapshot, { flow: "spec" }).groups;
  const [bug, chore, plain] = groups;
  assert.equal(bug.kind, "needs-refinement");
  assert.deepEqual(bug.reasons, ["issue #1 waits for the owner's approval of its examples"]);
  assert.equal(chore.kind, "needs-refinement");
  assert.equal(chore.reasons.some((reason) => reason.includes("E1 is wrong")), true);
  assert.equal(plain.kind, "needs-refinement");
  assert.equal(plain.reasons.length > 0, true);
});
