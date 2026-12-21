import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { classify } from "./queue.mjs";
import { pickRoot, routeRoot } from "./route.mjs";
import {
  buildOf,
  criteriaOf,
  examplesOf,
  flowOf,
  isSpecQuestion,
  LIMITS,
  questionsFrom,
  RENDER_HELD,
  RENDER_PASSED,
  renderHeld,
  rootFlow,
  specKind,
  specQuestion,
} from "./spec.mjs";
import { TEST_FIRST } from "./tdd.mjs";
import { item, REPO } from "./testing/fake-project.mjs";

const { renderRefineRequest } = await importDodGuard("lib", "refine-request-record.mjs");

const EXAMPLES = "## Examples\n\n### E1: total\n\n- Observe: the box shows 12\n- Source: > the total is shown (`docs/design.md:4`)\n- Why: players count";
const spec = (kind, examples = EXAMPLES) =>
  `<!-- archon:spec kind=${kind} -->\n\n## Request\n\nShow the total.\n\n${examples}\n\n## Acceptance criteria\n\n- [ ] E1: 12 shows\n`;
const ABOUT = [
  "The order screen has a box in its corner that is empty today. This issue fills it,",
  "so that a customer sees a number before they pay.",
  "",
  "The request does not say which number, and the two that fit tell the customer different things.",
];
const ABOUT_SHOWN =
  "The order screen has a box in its corner that is empty today. This issue fills it, so that a customer sees a number before they pay.\n\n" +
  "The request does not say which number, and the two that fit tell the customer different things.";
const QUESTION = [
  "### Q1: Should the box show the total or the count?",
  "",
  ...ABOUT,
  "",
  "- `total` The total: the box shows 12, the sum of the prices.",
  "- `count` The count: the box shows 3, the number of items.",
  "",
  "Recommended: `total`, because the request asks what the order costs.",
].join("\n");
const asking = (body) => body.replace("## Acceptance criteria", `## Questions for the owner\n\n${QUESTION}\n\n## Acceptance criteria`);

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
// Turns the test-first build on for one repository while a test runs.
const PILOT = "TychoHenzen/pilot";
function pilot(t) {
  TEST_FIRST.add(PILOT);
  t.after(() => TEST_FIRST.delete(PILOT));
}

test("classify builds a spec test first where TEST_FIRST lists the repository, and a chore or a spec elsewhere plainly", (t) => {
  pilot(t);
  const snapshot = todo([
    issue(5, spec("feature")),
    issue(6, "## Request\n\nShow the total."),
    issue(7, spec("chore")),
    issue(8, spec("bug"), [STEP_PLAN]),
  ]);
  const builds = (repository) =>
    classify(snapshot, { flow: "spec", repository }).groups.map(({ rootIssueNumber, build }) => [rootIssueNumber, build]);
  assert.deepEqual(builds(PILOT), [
    [5, "tdd"],
    [6, "plan"],
    [7, "plain"],
    [8, "plan"],
  ]);
  // Write-off left the test-first build on 2026-12-16 (owner, tdd.mjs).
  for (const repository of [REPO, "TychoHenzen/write-off"]) {
    assert.deepEqual(builds(repository), [
      [5, "plain"],
      [6, "plan"],
      [7, "plain"],
      [8, "plan"],
    ]);
  }
});

// A test-first build rerun after every example is closed does nothing, so a
// root whose newest render verdict held it back takes the plain build, and a
// later passed verdict gives it back the test-first build.
test("a root the render check held takes the plain build until a later check passes", () => {
  const held = { id: 11, body: `${RENDER_HELD}\n## Render check\n`, author_association: "NONE" };
  const passed = { id: 12, body: `${RENDER_PASSED}\n## Render check\n`, author_association: "NONE" };
  const chat = { id: 13, body: "Looks good.", author_association: "OWNER" };
  assert.equal(renderHeld([]), false);
  assert.equal(renderHeld([held, chat]), true);
  assert.equal(renderHeld([held, passed]), false);
  assert.equal(renderHeld([passed, held]), true);
  const body = spec("feature");
  const build = (comments) => buildOf({ body, structured: false, profiled: true, comments });
  assert.deepEqual([build([]), build([held]), build([held, passed])], ["tdd", "plain", "tdd"]);
  assert.equal(buildOf({ body, structured: false, profiled: true }), "tdd");
  const snapshot = todo([issue(5, body, [held])]);
  assert.equal(classify(snapshot, { flow: "spec", repository: "TychoHenzen/write-off" }).groups[0].build, "plain");
});

// complete-pr's ordinary path delivers one issue with no sub-issues, so the
// queue gives a root with sub-issues the plan path, which delivers them
// together.
test("a spec root with sub-issues keeps the plan build and flow", () => {
  const body = spec("feature");
  const root = { ...issue(5, body), children: [{ repository: REPO, number: 9 }] };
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
test("a spec root held only by its own branch is build work, read by the spec rules", (t) => {
  pilot(t);
  const branches = [{ name: "codex/5-total", openPullRequest: false }];
  const chore = classify({ ...todo([issue(5, spec("chore")), issue(6, spec("chore"))]), branches }, { flow: "spec", repository: REPO });
  assert.deepEqual(
    chore.groups.map(({ rootIssueNumber, kind, build, unfinishedTodo }) => [rootIssueNumber, kind, build, unfinishedTodo]),
    [
      [5, "hold", "plain", true],
      [6, "eligible", "plain", false],
    ],
  );
  assert.equal(pickRoot("build", chore, { readiness: new Map() }).issue, 5);
  const routed = routeRoot("build", chore, { readiness: new Map(), history: [], issue: 5 });
  assert.deepEqual([routed.action, routed.reason], ["next-ticket", "Todo, with its branch already pushed, a spec built by the plain build"]);

  // A feature with questions open still waits for the owner's answers first.
  const feature = (body) =>
    classify({ ...todo([issue(5, body)]), branches }, { flow: "spec", repository: PILOT });
  const open = feature(asking(spec("feature")));
  assert.equal(open.groups[0].unfinishedTodo, false);
  assert.equal(pickRoot("build", open, { readiness: new Map() }).issue, null);
  const answered = feature(spec("feature"));
  assert.deepEqual([answered.groups[0].build, answered.groups[0].unfinishedTodo], ["tdd", true]);
  assert.equal(pickRoot("build", answered, { readiness: new Map() }).issue, 5);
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

test("questionsFrom reads each question, its options and its recommendation", () => {
  const { questions, problems } = questionsFrom(asking(spec("feature")));
  assert.deepEqual(problems, []);
  assert.deepEqual(questions, [
    {
      id: "Q1",
      text: "Should the box show the total or the count?",
      about: ABOUT_SHOWN,
      options: [
        { id: "total", label: "The total", does: "the box shows 12, the sum of the prices." },
        { id: "count", label: "The count", does: "the box shows 3, the number of items." },
      ],
      recommendation: { option: "total", why: "because the request asks what the order costs." },
    },
  ]);
  assert.deepEqual(questionsFrom(spec("feature")), { questions: [], problems: [] });
  assert.equal(questionsFrom(asking(spec("feature")).replace(/\n/gu, "\r\n")).questions.length, 1);
});

test("a recommendation may say how confident refine-spec is", () => {
  const sure = asking(spec("feature")).replace("Recommended: `total`,", "Recommended: `total` (high confidence),");
  const { questions, problems } = questionsFrom(sure);
  assert.deepEqual(problems, []);
  assert.deepEqual(questions[0].recommendation, {
    option: "total",
    why: "because the request asks what the order costs.",
    confidence: "high",
  });
  const unsure = sure.replace("(high confidence)", "(very high confidence)");
  assert.match(questionsFrom(unsure).problems.join(), /Q1's confidence "very high" must be low, medium or high/u);
});

// pbi-ask shows each question as one select on a phone, so refine-spec
// hears of every fault before the owner is asked anything.
test("questionsFrom names every way a question breaks the format", () => {
  const faults = (question) => questionsFrom(asking(spec("feature")).replace(QUESTION, question)).problems;
  assert.match(faults(QUESTION.replace("count?", "count.")).join(), /Q1 does not end with a question mark/u);
  assert.match(faults(QUESTION.replace("count?", `${"x".repeat(LIMITS.question)}?`)).join(), /Q1's question runs to \d+ characters/u);
  // archon-home #126's question on 2026-12-12 had no explanation, and the
  // owner could not tell what it asked.
  const about = ABOUT.join("\n");
  assert.match(faults(QUESTION.replace(about, "")).join(), /Q1 has no explanation between its heading and its options/u);
  assert.match(faults(QUESTION.replace(about, "The box is empty today.")).join(), /Q1's explanation runs to 23 characters, and it needs at least 150/u);
  assert.match(faults(QUESTION.replace(about, "x".repeat(LIMITS.about[1] + 1))).join(), /Q1's explanation runs to 1501 characters, over the limit of 1500/u);
  assert.match(faults(QUESTION.replace(/\n- `count`.*$/mu, "")).join(), /Q1 offers 1 options, and a question offers 2 or 3/u);
  const four = QUESTION.replace("- `count`", "- `a` A: a.\n- `b` B: b.\n- `c` C: c.\n- `count`");
  assert.match(faults(four).join(), /Q1 offers 5 options/u);
  assert.match(faults(QUESTION.replace("`count` The count", "`Count` The count")).join(), /`Count` must be lowercase words joined by hyphens/u);
  assert.match(faults(QUESTION.replace("`count` The count", "`other` Other")).join(), /never `other`/u);
  assert.match(faults(QUESTION.replace("`count` The count", "`total` The count")).join(), /Q1 offers `total` twice/u);
  assert.match(faults(QUESTION.replace(/\nRecommended:.*$/mu, "")).join(), /Q1 has no "Recommended:/u);
  assert.match(faults(QUESTION.replace("Recommended: `total`", "Recommended: `sum`")).join(), /recommends `sum`, which is not one of its options/u);
  assert.match(faults(`${QUESTION}\n\nThe total reads better.`).join(), /neither an option nor its recommendation/u);
  assert.match(faults(`${QUESTION}\n\n${QUESTION}`).join(), /names a question twice/u);
  const five = [1, 2, 3, 4, 5].map((n) => QUESTION.replace("Q1", `Q${n}`)).join("\n\n");
  assert.match(faults(five).join(), /holds 5 questions, and one round asks at most 4/u);
  assert.match(faults("Nothing is open.").join(), /holds no `### Q1: <question>` heading/u);
});

test("a spec question is known by its text alone", () => {
  assert.equal(specQuestion(5, 1), 'Spec questions for #5: 1 question under "Questions for the owner" in the issue body, each a choice between two or three options.');
  assert.equal(isSpecQuestion(specQuestion(5, 3)), true);
  assert.equal(isSpecQuestion("Should the rename keep the old name?"), false);
});

test("the plan flow reads a spec body as unrefined, as it always did", () => {
  const snapshot = todo([issue(1, spec("chore"))]);
  assert.deepEqual(kinds(snapshot, "plan"), [[1, "needs-refinement", null]]);
});

test("the spec flow takes a chore and a spec with no open question for build, and holds a spec with no criteria", () => {
  const feature = spec("feature");
  const unchecked = feature.replace(/## Acceptance criteria[\s\S]*$/u, "");
  const snapshot = todo([issue(1, spec("chore")), issue(2, feature), issue(3, unchecked)]);
  assert.deepEqual(kinds(snapshot, "spec"), [
    [1, "eligible", "Todo"],
    [2, "eligible", "Todo"],
    [3, "needs-refinement", null],
  ]);
  const held = classify(snapshot, { flow: "spec" }).groups[2];
  assert.deepEqual(held.reasons, ["issue #3 has no checkbox under ## Acceptance criteria for a build to deliver"]);
});

test("a quoted request's own headings never read as the spec's sections", () => {
  const old = "## Outcome\n\nx\n\n## Examples\n\nold\n\n## Questions for the owner\n\n### Q1: Old?\n\n## Implementation notes\n\n- discovery-triage: none";
  const quoted = old
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
  const body = `<!-- archon:spec kind=feature -->\n\n## Request\n\n${quoted}\n\n${EXAMPLES}\n\n## Acceptance criteria\n\n- [ ] E1: 12 shows\n`;
  assert.equal(examplesOf(body), EXAMPLES);
  assert.deepEqual(questionsFrom(body), { questions: [], problems: [] });
  assert.deepEqual(kinds(todo([issue(1, body)]), "spec"), [[1, "eligible", "Todo"]]);
});

test("the spec flow holds a spec with open questions, and keeps every other refinement reason", () => {
  const request = { id: 8, body: renderRefineRequest({ reason: "E1 is wrong" }), author_association: "OWNER" };
  const snapshot = todo([issue(1, asking(spec("bug"))), issue(2, spec("chore"), [request]), issue(3, "")]);
  const groups = classify(snapshot, { flow: "spec" }).groups;
  const [bug, chore, plain] = groups;
  assert.equal(bug.kind, "needs-refinement");
  assert.deepEqual(bug.reasons, ["issue #1 waits for the owner's answers to its questions under ## Questions for the owner"]);
  assert.equal(chore.kind, "needs-refinement");
  assert.equal(chore.reasons.some((reason) => reason.includes("E1 is wrong")), true);
  assert.equal(plain.kind, "needs-refinement");
  assert.equal(plain.reasons.length > 0, true);
});
