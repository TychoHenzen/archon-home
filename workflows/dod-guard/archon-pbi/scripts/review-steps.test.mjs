import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lensBrief,
  lensByQuestion,
  planStatuses,
  problemLenses,
  refusedLenses,
  stoppedAt,
} from "./review-steps.mjs";

const plan = [
  {
    slot: "file:a.mjs",
    questions: [
      { id: "F1", lens: "review-pr-feature", question: "q1", files: ["a.mjs"], risk: "r" },
      { id: "H1", lens: "dod-guard:review-pr-hygiene", question: "q2", files: ["a.mjs"], risk: "r" },
    ],
  },
  { slot: "criterion:1", excluded: { lens: "review-pr-design", reason: "no design surface" } },
];

test("planStatuses marks answered questions verified and unanswered questions unanswered", () => {
  const answers = [
    { id: "F1", status: "answered" },
    { id: "H1", status: "unanswered" },
  ];
  const statuses = planStatuses(plan, answers);
  assert.deepEqual(
    statuses[0].questions.map(({ status }) => status),
    ["verified", "unanswered"],
  );
  assert.deepEqual(statuses[1], plan[1]);
});

// A judge answers its own questions, so it is told where the planner would
// look, but not the risk the planner had in mind.
test("a lens brief holds only that lens's slots, with each question's files and no risk", () => {
  assert.deepEqual(lensBrief(plan, "feature"), [
    { slot: "file:a.mjs", questions: [{ id: "F1", question: "q1", files: ["a.mjs"] }] },
  ]);
  assert.deepEqual(
    lensBrief(plan, "hygiene")[0].questions.map(({ id }) => id),
    ["H1"],
  );
  assert.deepEqual(lensBrief(plan, "design"), [{ slot: "criterion:1", excluded: plan[1].excluded }]);
  assert.deepEqual(lensBrief(plan, "reliability"), []);
});

test("a problem with an answer goes to the lens that owns the question it names", () => {
  const lensOfId = lensByQuestion(plan);
  const ids = [...lensOfId.keys()];
  assert.deepEqual(problemLenses("missing answer for H1", ids, lensOfId), ["hygiene"]);
  assert.deepEqual(problemLenses("F1: answered without a path", ids, lensOfId), ["feature"]);
  assert.deepEqual(problemLenses("answers file is for another plan", ids, lensOfId), []);
  assert.deepEqual(problemLenses("missing answer for F10", ids, lensOfId), []);
});

test("refusedLenses names each judge a refusal cites, once", () => {
  const message =
    "Incomplete reviewer results; do not post: review-pr-design: missing ruling; " +
    "review-pr-design: x; review-pr-hygiene returned a finding without line";
  assert.deepEqual(refusedLenses(message), ["design", "hygiene"]);
  assert.deepEqual(refusedLenses("The reviewer results must be a JSON array"), []);
});

test("stoppedAt names the first step that is missing or not ready", () => {
  const ready = { state: "ready" };
  assert.equal(
    stoppedAt({ prep: ready, plan: ready, judge: { state: "blocked", blocked: "refused twice" } }).blocked,
    "refused twice",
  );
  assert.equal(stoppedAt({ prep: ready, plan: ready }).name, "judge");
  const all = Object.fromEntries(["prep", "plan", "judge", "build"].map((name) => [name, ready]));
  assert.equal(stoppedAt(all), null);
});
