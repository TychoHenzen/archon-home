import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import {
  LENSES,
  lensBrief,
  nextBatch,
  nextBatches,
  planStatuses,
  refusedLenses,
  SLOTS,
  sendBatch,
  stoppedAt,
} from "./review-steps.mjs";
import { reviewGh } from "./review-io.mjs";
import { scanArgs } from "./review.mjs";

const REVIEW = fileURLToPath(new URL("./review.mjs", import.meta.url));
const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
const HEAD = "0909090909090909090909090909090909090909";

const pending = (batch, problems = ["answers file is missing"]) => ({ batch, questions: 2, problems });

// A batch that failed every rung is given up, never a stop: the owner wants
// the one review to post what it found, not a question about one batch.
test("nextBatch sends a batch back once on the cheap tier, then once on stage-standard, then skips it", () => {
  let attempts = {};
  const rungs = [];
  for (let index = 0; index < 3; index += 1) {
    const next = nextBatch([pending("b1")], attempts);
    rungs.push(`${next.model}/${next.agent}`);
    attempts = sendBatch(attempts, next.batch);
  }
  assert.deepEqual(rungs, ["small/stage-cheap", "small/stage-cheap", "medium/stage-standard"]);
  assert.deepEqual(nextBatch([pending("b1", ["answers file is truncated"])], attempts), {
    state: "skip",
    batch: "b1",
    failures: "answers file is truncated",
  });
  assert.deepEqual(nextBatch([], attempts), { state: "done" });
});

test("the first dispatch carries no failure record", () => {
  assert.equal(nextBatch([pending("b1")], {}).failures, "");
});

// Batches run side by side so the investigation does not take most of the
// review. A spent batch takes no slot, and each batch keeps its own rung.
test("nextBatches fills at most SLOTS slots with distinct batches that still have a rung left", () => {
  const spent = sendBatch(sendBatch(sendBatch({}, "b1"), "b1"), "b1");
  const attempts = sendBatch(spent, "b2");
  const runs = nextBatches(["b1", "b2", "b3", "b4", "b5"].map((batch) => pending(batch)), attempts);
  assert.equal(runs.length, SLOTS);
  assert.deepEqual(
    runs.map(({ batch, model, failures }) => [batch, model, failures]),
    [
      ["b2", "small", "answers file is missing"],
      ["b3", "small", ""],
      ["b4", "small", ""],
    ],
  );
  assert.deepEqual(nextBatches([pending("b1")], spent), []);
});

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

test("a lens brief holds only that lens's slots and no question's risk or files", () => {
  assert.deepEqual(lensBrief(plan, "feature"), [
    { slot: "file:a.mjs", questions: [{ id: "F1", question: "q1", status: undefined }] },
  ]);
  assert.deepEqual(
    lensBrief(plan, "hygiene")[0].questions.map(({ id }) => id),
    ["H1"],
  );
  assert.deepEqual(lensBrief(plan, "design"), [{ slot: "criterion:1", excluded: plan[1].excluded }]);
  assert.deepEqual(lensBrief(plan, "reliability"), []);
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
    stoppedAt({ prep: ready, plan: ready, investigate: { state: "blocked", blocked: "b2 failed" } }).blocked,
    "b2 failed",
  );
  assert.equal(stoppedAt({ prep: ready, plan: ready }).name, "investigate");
  const all = Object.fromEntries(
    ["prep", "plan", "investigate", "verify", "judge", "build"].map((name) => [name, ready]),
  );
  assert.equal(stoppedAt(all), null);
});

function review(args) {
  const run = spawnSync(process.execPath, [REVIEW, ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout) : null;
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const stageOf = (dir, name) => readJson(join(dir, `stage-${name}.json`));

// A review directory at the judge step: the pr-909 inputs, verified answers,
// and each lens's fixture result as its judge file.
function judgeDir(t) {
  const dir = scratch(t, "pbi-review-");
  cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD }));
  for (const name of ["prep", "plan", "investigate", "verify"]) {
    writeFileSync(join(dir, `stage-${name}.json`), JSON.stringify({ state: "ready" }));
  }
  for (const result of readJson(join(dir, "results.json"))) {
    writeFileSync(join(dir, `judge-${result.reviewer.replace("review-pr-", "")}.json`), JSON.stringify(result));
  }
  return dir;
}

test("judged accepts four valid judge files and records the candidate counts", (t) => {
  const dir = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  const judge = stageOf(dir, "judge");
  assert.equal(judge.state, "ready");
  assert.ok(existsSync(join(dir, "candidates.json")));
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, judge.judged + judge.scanner > 0 ? "run" : "skip");
});

test("judged asks only the refused lens for its one correction, and blocks on a second refusal", (t) => {
  const dir = judgeDir(t);
  writeFileSync(
    join(dir, "judge-design.json"),
    JSON.stringify({ reviewer: "review-pr-feature", rulings: [], findings: [] }),
  );
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge"), { state: "redo", round: 1, redo: ["design"] });
  assert.match(readFileSync(join(dir, "redo-design.txt"), "utf8"), /not review-pr-design/u);
  const plan = review(["judge-plan", `--dir=${dir}`]);
  assert.deepEqual(
    LENSES.map((lens) => plan[lens]),
    ["skip", "run", "skip", "skip"],
  );
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "blocked");
  assert.match(stageOf(dir, "judge").blocked, /refused twice/u);
});

test("build writes the payload from the merge file and reports the recommendation", (t) => {
  const dir = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  review(["build", `--dir=${dir}`, "--merged=run"]);
  const built = stageOf(dir, "build");
  assert.equal(built.state, "ready");
  assert.ok(["BLOCK", "REQUEST_CHANGES", "APPROVE"].includes(built.recommendation));
  assert.ok(existsSync(join(dir, "payload.json")));
});

test("a refused merge file gets one correction round, then blocks", (t) => {
  const dir = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  writeFileSync(join(dir, "merge.json"), JSON.stringify({ groups: [], scanner: [] }));
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "redo");
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).failures, "");
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "blocked");
});

test("every step after a stopped one is a no-op", (t) => {
  const dir = judgeDir(t);
  writeFileSync(join(dir, "stage-verify.json"), JSON.stringify({ state: "blocked", blocked: "b1 failed" }));
  assert.equal(review(["judge-plan", `--dir=${dir}`]).state, "halt");
  assert.deepEqual(review(["judged", `--dir=${dir}`]), { state: "halt" });
  assert.equal(existsSync(join(dir, "stage-judge.json")), false);
  const post = review([
    "post",
    `--prep=${JSON.stringify({ state: "ready", dir, head: HEAD })}`,
    "--repository=o/r",
    "--pr=7",
  ]);
  assert.equal(post.outcome, "blocked");
  assert.equal(post.blocked, "b1 failed");
});

function answerBatch(dir, batch) {
  const doc = readJson(join(dir, "batches", `${batch}.json`));
  const answers = doc.questions.map(({ slot, id }) => ({ slot, id, status: "unanswered", searched: "the diff" }));
  writeFileSync(
    join(dir, "answers", `${batch}.json`),
    JSON.stringify({ planHash: doc.planHash, headSha: doc.headSha, batch: doc.batch, answers }),
  );
}

const exitOf = (args) => spawnSync(process.execPath, [REVIEW, ...args], { encoding: "utf8" }).status;

// The batches one batch-next wave sends, in slot order. An unused slot's
// fields are empty.
function wave(next) {
  return Array.from({ length: SLOTS }, (_, slot) => ({
    batch: next[`s${slot}_batch`],
    model: next[`s${slot}_model`],
    failures: next[`s${slot}_failures`],
  })).filter(({ batch }) => batch !== "");
}

// Runs batch-next wave after wave until no batch is left, the way the
// pbi-review-verify loop does, and hands each sent batch to `answer`.
function investigate(dir, answer) {
  for (
    let next = review(["batch-next", `--dir=${dir}`]);
    next.state === "run";
    next = review(["batch-next", `--dir=${dir}`])
  ) {
    wave(next).forEach(answer);
  }
}

function planned(t, plan) {
  const repo = initRepo(t, "pbi-review-repo-");
  const dir = scratch(t, "pbi-review-");
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: repo }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  review(["plan-check", `--dir=${dir}`]);
  return { repo, dir };
}

// Four slots of eight questions each, so plan-check cuts four batches.
function fourBatchPlan() {
  const [question] = readJson(join(FIXTURE, "plan.json"))[0].questions;
  return [0, 1, 2, 3].map((slot) => ({
    slot: `file:s${slot}.test.mjs`,
    questions: Array.from({ length: 8 }, (_, index) => ({
      ...question,
      id: `F${slot * 8 + index + 1}`,
      files: [`s${slot}.test.mjs`],
    })),
  }));
}

test("batch-next sends three batches in one wave, each recorded once, and the fourth in the next wave", (t) => {
  const { repo, dir } = planned(t, fourBatchPlan());
  assert.equal(stageOf(dir, "plan").batches, 4);
  const first = review(["batch-next", `--dir=${dir}`]);
  assert.equal(first.state, "run");
  assert.deepEqual(
    wave(first).map(({ batch, model }) => [batch, model]),
    [
      ["b01", "small"],
      ["b02", "small"],
      ["b03", "small"],
    ],
  );
  assert.equal(first.s0_answers_file, join(dir, "answers", "b01.json"));
  const sent = readJson(join(dir, "attempts.json"));
  assert.deepEqual(
    Object.entries(sent).map(([batch, { sent: count }]) => [batch, count]),
    [
      ["b01", 1],
      ["b02", 1],
      ["b03", 1],
    ],
  );
  wave(first).forEach(({ batch }) => answerBatch(dir, batch));
  assert.equal(exitOf(["batch-left", `--dir=${dir}`]), 1);
  const second = review(["batch-next", `--dir=${dir}`]);
  assert.deepEqual(
    wave(second).map(({ batch }) => batch),
    ["b04"],
  );
  assert.deepEqual([second.s1_batch, second.s1_model, second.s2_batch], ["", "", ""]);
  answerBatch(dir, "b04");
  assert.equal(exitOf(["batch-left", `--dir=${dir}`]), 0);
  assert.equal(review(["batch-next", `--dir=${dir}`]).state, "done");
  review(["answers", `--dir=${dir}`, `--repo=${repo}`]);
  assert.equal(stageOf(dir, "investigate").state, "ready");
});

// A batch whose investigator keeps failing must not hold the others back:
// they finish in the first wave, and it alone climbs the ladder.
test("a failing batch climbs its own ladder while the others in its wave finish", (t) => {
  const { dir } = planned(t, fourBatchPlan());
  const rungs = [];
  investigate(dir, ({ batch, model }) => {
    if (batch === "b02") {
      rungs.push(model);
    } else {
      answerBatch(dir, batch);
    }
  });
  assert.deepEqual(rungs, ["small", "small", "medium"]);
  const attempts = readJson(join(dir, "attempts.json"));
  assert.deepEqual(
    ["b01", "b02", "b03", "b04"].map((batch) => attempts[batch].sent),
    [1, 3, 1, 1],
  );
  assert.equal(attempts.b02.gaveUp, true);
  assert.equal(exitOf(["batch-left", `--dir=${dir}`]), 0);
});

// The owner will not have one pull request hold the merge queue for hours of
// verify rounds, so the review verifies once and sends nothing back.
test("a rejected batch is never dispatched again: its questions go to the judges unanswered with the gap", (t) => {
  const repo = initRepo(t, "pbi-review-repo-");
  const dir = scratch(t, "pbi-review-");
  cpSync(join(FIXTURE, "plan.json"), join(dir, "plan.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: repo }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  review(["plan-check", `--dir=${dir}`]);
  const planned = stageOf(dir, "plan");
  assert.equal(planned.state, "ready");
  // The largest body and inline comment the review can post are known before any investigator runs.
  assert.ok(planned.bodyBound > 0 && planned.bodyBound <= 8000, JSON.stringify(planned));
  assert.ok(planned.commentBound > 0 && planned.commentBound <= 2000, JSON.stringify(planned));
  const opened = review(["batch-next", `--dir=${dir}`]);
  const [first] = wave(opened);
  assert.deepEqual([opened.state, first.model, first.failures], ["run", "small", ""]);
  wave(opened).forEach(({ batch }) => answerBatch(dir, batch));
  investigate(dir, ({ batch }) => answerBatch(dir, batch));
  assert.equal(exitOf(["batch-left", `--dir=${dir}`]), 0);
  review(["answers", `--dir=${dir}`, `--repo=${repo}`]);
  assert.equal(stageOf(dir, "investigate").state, "ready");
  const gap = "F1 names no search; read lib/a.mjs:12";
  const rejected = review(["reject", `--dir=${dir}`, `--failed=${JSON.stringify([{ batch: first.batch, gap }])}`]);
  assert.deepEqual(rejected, { state: "ready", rejected: [first.batch] });
  assert.equal(stageOf(dir, "investigate").state, "ready");
  assert.equal(exitOf(["verified", `--dir=${dir}`]), 0);
  assert.equal(exitOf(["batch-left", `--dir=${dir}`]), 0);
  assert.equal(review(["batch-next", `--dir=${dir}`]).state, "done");
  assert.ok(existsSync(join(dir, "rejected", `${first.batch}.json`)));
  const ids = new Set(readJson(join(dir, "batches", `${first.batch}.json`)).questions.map(({ id }) => id));
  const merged = readJson(join(dir, "answers.json")).answers.filter(({ id }) => ids.has(id));
  assert.equal(merged.length, ids.size);
  assert.ok(
    merged.every(({ status, searched }) => status === "unanswered" && searched.includes(gap)),
    JSON.stringify(merged),
  );
  assert.equal(readJson(join(dir, "attempts.json"))[first.batch].gaveUp, true);
  review(["judge-plan", `--dir=${dir}`]);
  const statuses = readJson(join(dir, "plan.json")).flatMap((entry) => entry.questions.map(({ status }) => status));
  assert.deepEqual([...new Set(statuses)], ["unanswered"]);
  assert.ok(existsSync(join(dir, "brief-feature.json")));
});

test("a batch that failed every try is given up unanswered, and the review goes on", (t) => {
  const repo = initRepo(t, "pbi-review-repo-");
  const dir = scratch(t, "pbi-review-");
  cpSync(join(FIXTURE, "plan.json"), join(dir, "plan.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: repo }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  review(["plan-check", `--dir=${dir}`]);
  let given = "";
  let sent = 0;
  investigate(dir, ({ batch }) => {
    given ||= batch;
    if (batch === given) {
      sent += 1;
    } else {
      answerBatch(dir, batch);
    }
  });
  assert.equal(sent, 3);
  assert.equal(readJson(join(dir, "attempts.json"))[given].gaveUp, true);
  const left = readJson(join(dir, "answers", `${given}.json`)).answers;
  assert.ok(left.every(({ status, searched }) => status === "unanswered" && /^not investigated: this batch failed 3 times/u.test(searched)));
  assert.equal(exitOf(["batch-left", `--dir=${dir}`]), 0);
  review(["answers", `--dir=${dir}`, `--repo=${repo}`]);
  assert.equal(stageOf(dir, "investigate").state, "ready");
  review(["reject", `--dir=${dir}`, `--failed=${JSON.stringify([{ batch: given, gap: "F1 names no search" }])}`]);
  assert.equal(stageOf(dir, "verify").state, "ready", "a given-up batch is never sent back");
  assert.equal(exitOf(["verified", `--dir=${dir}`]), 0);
});

test("answers refuses an investigator that wrote in the checkout", (t) => {
  const repo = initRepo(t, "pbi-review-repo-");
  writeFileSync(join(repo, "stray.txt"), "x\n");
  const dir = scratch(t, "pbi-review-");
  cpSync(join(FIXTURE, "plan.json"), join(dir, "plan.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: repo }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  review(["plan-check", `--dir=${dir}`]);
  investigate(dir, ({ batch }) => answerBatch(dir, batch));
  review(["answers", `--dir=${dir}`, `--repo=${repo}`]);
  assert.match(stageOf(dir, "investigate").blocked, /wrote in the checkout: \?\? stray\.txt/u);
});

test("post blocks rather than fails when prep never ran", () => {
  const post = review(["post", "--prep=", "--repository=o/r", "--pr=7"]);
  assert.deepEqual([post.outcome, post.blocked], ["blocked", "review-pr's prep never ran"]);
});

test("post reports an existing review as advanced without touching GitHub", () => {
  const prep = { state: "exists", dir: "", head: "", summary: "review u is already posted at abc: APPROVE" };
  const post = review(["post", `--prep=${JSON.stringify(prep)}`, "--repository=o/r", "--pr=7"]);
  assert.deepEqual([post.outcome, post.summary], ["advanced", prep.summary]);
});

// Exit 3 is review-findings.mjs refusing its flags; with flags it accepts, an
// empty plugin list fails later, at the quality-guard lookup.
test("prep's scan hands review-pr the merge base in flags its scan accepts", (t) => {
  const dir = scratch(t);
  const registry = join(dir, "plugins.json");
  writeFileSync(registry, "[]");
  const base = "b".repeat(40);
  const args = scanArgs({ registry, repo: dir, dir, base });
  assert.ok(args.includes(`--base=${base}`), args.join(" "));
  const findings = dodGuardPath("skills/review-pr/scripts/review-findings.mjs");
  const scan = spawnSync(process.execPath, [findings, ...args], { encoding: "utf8" });
  assert.notEqual(scan.status, 3, scan.stderr);
  assert.match(scan.stderr, /quality-guard/u);
});

test("the review's gh asks a read again after a 502, and posts the review once only", () => {
  const busy = { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)\n" };
  const scripted = (...replies) => {
    const calls = [];
    const spawn = (command, args) => {
      calls.push(args);
      return replies[calls.length - 1];
    };
    return { calls, gh: reviewGh({ spawn, pauses: [2000, 8000], pause: () => {} }) };
  };
  const read = scripted(busy, { status: 0, stdout: '{"head":{"sha":"abc"}}', stderr: "" });
  assert.equal(read.gh(["api", "repos/o/r/pulls/7"]), '{"head":{"sha":"abc"}}');
  assert.equal(read.calls.length, 2);

  const post = scripted(busy, { status: 0, stdout: "{}", stderr: "" });
  assert.throws(() => post.gh(["api", "--method", "POST", "repos/o/r/pulls/7/reviews", "--input", "payload.json"]), /^Error: gh: Server Error \(HTTP 502\)$/u);
  assert.equal(post.calls.length, 1);
});
