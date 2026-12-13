import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { commitAll, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import {
  LENSES,
  lensBrief,
  lensByQuestion,
  planStatuses,
  problemLenses,
  refusedLenses,
  stoppedAt,
} from "./review-steps.mjs";
import { reviewGh } from "./review-io.mjs";
import { scanArgs } from "./review.mjs";

const REVIEW = fileURLToPath(new URL("./review.mjs", import.meta.url));
const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
const HEAD = "0909090909090909090909090909090909090909";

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

function review(args) {
  const run = spawnSync(process.execPath, [REVIEW, ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout) : null;
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const stageOf = (dir, name) => readJson(join(dir, `stage-${name}.json`));

// Writes prep's output where the review node puts it, in the run's folder,
// and returns its path. An empty output is the prep that never ran.
function prepFile(dir, prep) {
  const file = join(dir, "prepped.json");
  writeFileSync(file, prep === "" ? "" : JSON.stringify(prep));
  return file;
}

const CITED = "cited.txt";

// The answers each lens's judge wrote for its own questions, by lens. Every
// answer cites the first line of a file committed in the checkout.
function lensAnswers(dir) {
  const byLens = Object.fromEntries(LENSES.map((lens) => [lens, []]));
  for (const { slot, questions } of readJson(join(dir, "plan.json"))) {
    for (const { id, lens } of questions ?? []) {
      const answer = { id, slot, status: "answered", path: CITED, line: 1, fact: "the line says so" };
      byLens[lens.replace("review-pr-", "")].push(answer);
    }
  }
  return byLens;
}

const answersFile = (dir, lens) => join(dir, `answers-${lens}.json`);

// A review directory after the four judges ran: the pr-909 inputs, the plan
// cut into batches, each lens's answers to its own questions, and each lens's
// fixture result as its judge file.
function judgeDir(t) {
  const repo = initRepo(t, "pbi-review-repo-");
  writeFileSync(join(repo, CITED), "one line\n");
  commitAll(repo);
  const dir = scratch(t, "pbi-review-");
  cpSync(FIXTURE, dir, { recursive: true });
  rmSync(join(dir, "answers.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: repo }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  review(["plan-check", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "plan").state, "ready");
  for (const [lens, answers] of Object.entries(lensAnswers(dir))) {
    writeFileSync(answersFile(dir, lens), JSON.stringify(answers));
  }
  for (const result of readJson(join(dir, "results.json"))) {
    writeFileSync(join(dir, `judge-${result.reviewer.replace("review-pr-", "")}.json`), JSON.stringify(result));
  }
  return { dir, repo };
}

test("judge-plan briefs each lens on its own questions and where to write its answers", (t) => {
  const { dir } = judgeDir(t);
  const plan = review(["judge-plan", `--dir=${dir}`]);
  assert.deepEqual(
    LENSES.map((lens) => plan[lens]),
    ["run", "run", "run", "run"],
  );
  const brief = readJson(join(dir, "brief-design.json"));
  assert.equal(brief.answers, answersFile(dir, "design"));
  assert.deepEqual(
    brief.slots.flatMap(({ questions }) => questions.map(({ id, files }) => [id, files.length])),
    [["D1", 1]],
  );
});

// The planned bounds on the review's size are known before any judge runs.
test("plan-check reports the largest body and inline comment the review can post", (t) => {
  const { dir } = judgeDir(t);
  const planned = stageOf(dir, "plan");
  assert.ok(planned.bodyBound > 0 && planned.bodyBound <= 8000, JSON.stringify(planned));
  assert.ok(planned.commentBound > 0 && planned.commentBound <= 2000, JSON.stringify(planned));
});

test("judged merges the judges' answers and saves every question as verified", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  const merged = readJson(join(dir, "answers.json")).answers;
  assert.deepEqual(merged.map(({ id }) => id).sort(), ["D1", "F1", "H1", "R1"]);
  const statuses = readJson(join(dir, "plan.json")).flatMap((entry) => entry.questions.map(({ status }) => status));
  assert.deepEqual([...new Set(statuses)], ["verified"]);
});

// A judge that cites a line the file does not have made the answer up, so it
// alone is asked again, and a second bad answers file stops the review.
test("judged sends a bad citation back to the lens that wrote it, once", (t) => {
  const { dir } = judgeDir(t);
  const [answer] = lensAnswers(dir).reliability;
  writeFileSync(answersFile(dir, "reliability"), JSON.stringify([{ ...answer, line: 99 }]));
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge"), { state: "redo", round: 1, redo: ["reliability"] });
  assert.match(readFileSync(join(dir, "redo-reliability.txt"), "utf8"), /answers-reliability\.json: R1: /u);
  assert.equal(existsSync(join(dir, "answers.json")), false);
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /refused twice: review-pr-reliability/u);
});

test("judged asks a lens again when it answered none of its questions or another lens's", (t) => {
  const { dir } = judgeDir(t);
  rmSync(answersFile(dir, "hygiene"));
  writeFileSync(answersFile(dir, "design"), JSON.stringify(lensAnswers(dir).feature));
  review(["judged", `--dir=${dir}`]);
  assert.deepEqual(stageOf(dir, "judge").redo, ["design", "hygiene"]);
  assert.match(readFileSync(join(dir, "redo-design.txt"), "utf8"), /answers "F1", which is not a question of this lens/u);
  assert.match(readFileSync(join(dir, "redo-hygiene.txt"), "utf8"), /missing answer for H1/u);
});

test("an answer the judge could not find stays unanswered in the plan", (t) => {
  const { dir } = judgeDir(t);
  const [{ id, slot }] = lensAnswers(dir).hygiene;
  writeFileSync(
    answersFile(dir, "hygiene"),
    JSON.stringify([{ id, slot, status: "unanswered", searched: "read the test file, searched for parse-error" }]),
  );
  review(["judged", `--dir=${dir}`]);
  const saved = readJson(join(dir, "plan.json")).flatMap((entry) => entry.questions);
  assert.equal(saved.find((question) => question.id === id).status, "unanswered");
});

test("judged refuses a judge that wrote in the checkout", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "stray.txt"), "x\n");
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /a judge wrote in the checkout: \?\? stray\.txt/u);
});

test("judged accepts four valid judge files and records the candidate counts", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  const judge = stageOf(dir, "judge");
  assert.equal(judge.state, "ready");
  assert.ok(existsSync(join(dir, "candidates.json")));
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, judge.judged + judge.scanner > 0 ? "run" : "skip");
});

test("judged asks only the refused lens for its one correction, and blocks on a second refusal", (t) => {
  const { dir } = judgeDir(t);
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
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  review(["build", `--dir=${dir}`, "--merged=run"]);
  const built = stageOf(dir, "build");
  assert.equal(built.state, "ready");
  assert.ok(["BLOCK", "REQUEST_CHANGES", "APPROVE"].includes(built.recommendation));
  assert.ok(existsSync(join(dir, "payload.json")));
});

test("a refused merge file gets one correction round, then blocks", (t) => {
  const { dir } = judgeDir(t);
  review(["judged", `--dir=${dir}`]);
  writeFileSync(join(dir, "merge.json"), JSON.stringify({ groups: [], scanner: [] }));
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "redo");
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).failures, "");
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "blocked");
});

test("every step after a stopped one is a no-op", (t) => {
  const { dir } = judgeDir(t);
  writeFileSync(join(dir, "stage-plan.json"), JSON.stringify({ state: "blocked", blocked: "b1 failed" }));
  assert.equal(review(["judge-plan", `--dir=${dir}`]).state, "halt");
  assert.deepEqual(review(["judged", `--dir=${dir}`]), { state: "halt" });
  assert.equal(existsSync(join(dir, "stage-judge.json")), false);
  const post = review([
    "post",
    `--prep=${prepFile(dir, { state: "ready", dir, head: HEAD })}`,
    "--repository=o/r",
    "--pr=7",
  ]);
  assert.equal(post.outcome, "blocked");
  assert.equal(post.blocked, "b1 failed");
});

test("post blocks rather than fails when prep never ran", (t) => {
  const post = review(["post", `--prep=${prepFile(scratch(t), "")}`, "--repository=o/r", "--pr=7"]);
  assert.deepEqual([post.outcome, post.blocked], ["blocked", "review-pr's prep never ran"]);
});

test("post reports an existing review as advanced without touching GitHub", (t) => {
  const prep = { state: "exists", dir: "", head: "", summary: "review u is already posted at abc: APPROVE" };
  const post = review(["post", `--prep=${prepFile(scratch(t), prep)}`, "--repository=o/r", "--pr=7"]);
  assert.deepEqual([post.outcome, post.summary], ["advanced", prep.summary]);
});

// E2: post reads prep's output from the run's folder, not its command line, so
// a prep over 40,000 characters (Windows refuses a command line over 32,767)
// still gets its review result.
test("post answers from a 40,000-character prep in a file", (t) => {
  const summary = "review u is already posted at abc: APPROVE, with every finding listed. ".repeat(600).trim();
  const prep = { state: "exists", dir: "", head: "", summary };
  const file = prepFile(scratch(t), prep);
  assert.ok(readFileSync(file, "utf8").length > 40_000);
  const post = review(["post", `--prep=${file}`, "--repository=o/r", "--pr=7"]);
  assert.deepEqual([post.outcome, post.summary], ["advanced", summary]);
  const stopped = review(["post", `--prep=${prepFile(scratch(t), { state: "blocked", blocked: summary })}`, "--repository=o/r", "--pr=7"]);
  assert.deepEqual([stopped.outcome, stopped.summary], ["blocked", "review-pr stopped at prep"]);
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
