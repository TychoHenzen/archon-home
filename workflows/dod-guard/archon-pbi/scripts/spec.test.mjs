import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { classify } from "./queue.mjs";
import {
  approvalQuestion,
  approvalRecord,
  approved,
  examplesHash,
  examplesOf,
  flowOf,
  isApprovalQuestion,
  specKind,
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

test("classify marks a spec root to be built test first and any other root by its plan", () => {
  const snapshot = todo([issue(5, spec("feature")), issue(6, "## Request\n\nShow the total.")]);
  const builds = classify(snapshot, { flow: "spec" }).groups.map(({ rootIssueNumber, build }) => [rootIssueNumber, build]);
  assert.deepEqual(builds, [
    [5, "tdd"],
    [6, "plan"],
  ]);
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

test("the spec flow takes a chore and an approved spec for build", () => {
  const feature = spec("feature");
  const snapshot = todo([issue(1, spec("chore")), issue(2, feature, [approval(feature)])]);
  assert.deepEqual(kinds(snapshot, "spec"), [
    [1, "eligible", "Todo"],
    [2, "eligible", "Todo"],
  ]);
});

test("a quoted request's own headings never read as the spec's sections", () => {
  const old = "## Outcome\n\nx\n\n## Examples\n\nold\n\n## Implementation notes\n\n- discovery-triage: none";
  const quoted = old
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const body = `<!-- archon:spec kind=chore -->\n\n## Request\n\n${quoted}\n\n${EXAMPLES}\n`;
  assert.equal(examplesOf(body), EXAMPLES);
  assert.deepEqual(kinds(todo([issue(1, body)]), "spec"), [[1, "eligible", "Todo"]]);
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
