import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { test } from "node:test";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import {
  LENSES,
  lensBrief,
  lensByQuestion,
  planStatuses,
  problemLenses,
  refusedLenses,
  stoppedAt,
} from "./review-steps.mjs";
import { saveJudge } from "./review-judge.mjs";
import { findings, inputs } from "./review-io.mjs";
import { reviewGh } from "./review-io.mjs";
import { reviewScope, saveMerge, scanArgs } from "./review.mjs";
import { prepFile, review } from "./testing/review-cli.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
const HEAD = "0909090909090909090909090909090909090909";
const POSTED = "https://github.com/o/r/pull/7#pullrequestreview-55";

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

test("review file scopes replace planner evidence with only merge evidence", (t) => {
  const dir = realpathSync(scratch(t));
  const manifest = join(dir, "review-files.json");
  const options = { dir, artifacts: dir, pack: dir, plugin: dir };
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ root: dir, diff: "not-an-authority" }));
  writeFileSync(join(dir, "unified0.diff"), "evidence");
  writeFileSync(join(dir, "AGENTS.md"), "instructions");
  review(["scope", "--phase=plan", ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)]);
  let scopes = JSON.parse(readFileSync(manifest, "utf8"));
  assert.equal(scopes.diff, join(dir, "unified0.diff"));
  assert.equal(scopes.agents, join(dir, "AGENTS.md"));
  assert.equal(scopes.facts, undefined);
  const stale = join(dir, "merge.json");
  writeFileSync(stale, "{}");
  reviewScope({ ...options, phase: "merge" });
  assert.equal(existsSync(stale), false);
  scopes = JSON.parse(readFileSync(manifest, "utf8"));
  assert.deepEqual(Object.keys(scopes).sort(), ["candidates", "plan", "role", "skill", "stage_rules"]);
});

test("a merge reply writes only merge.json, without replacing an earlier save", (t) => {
  const dir = scratch(t);
  const file = join(dir, "merge.json");
  saveMerge({ dir }, { outcome: "blocked", payload: "anything" });
  assert.equal(existsSync(file), false);
  const payload = JSON.stringify({ groups: [], scanner: [] });
  saveMerge({ dir }, { outcome: "written", payload });
  assert.equal(readFileSync(file, "utf8"), payload);
  assert.throws(() => saveMerge({ dir }, { outcome: "written", payload }), /EEXIST/u);
});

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

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const stageOf = (dir, name) => readJson(join(dir, `stage-${name}.json`));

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
  const files = inputs(dir);
  findings(["slots", files.diff, files.pbi, files.subIssues, `--out=${join(dir, "slots.json")}`]);
  findings(["violations", files.scan, files.diff, `--out=${join(dir, "violations.json")}`]);
  const reply = { outcome: "written", summary: "planned", payload: readFileSync(join(dir, "plan.json"), "utf8") };
  review(["save-plan", `--dir=${dir}`], {}, JSON.stringify(reply));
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
test("save-plan reports the largest body and inline comment the review can post", (t) => {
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
  const redo = readFileSync(join(dir, "redo-design.txt"), "utf8");
  assert.match(redo, /answers "F1", which is not a question of this lens/u);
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

// E1: one of the four parallel judges wrote `added_list.tmp` at the top of the
// checkout. The file leaves the checkout, no judge runs again, and the review
// goes on to its merge round.
test("E1: a judge's untracked scratch file leaves the checkout and no judge runs again", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  mkdirSync(join(repo, "notes"));
  writeFileSync(join(repo, "notes", "more.txt"), "x\n");
  const results = LENSES.map((lens) => readFileSync(join(dir, `judge-${lens}.json`), "utf8"));
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  assert.equal(git(repo, ["status", "--porcelain", "--untracked-files=all"]), "");
  assert.equal(readFileSync(join(dir, "checkout-scratch", "added_list.tmp"), "utf8"), "a.mjs\n");
  assert.equal(readFileSync(join(dir, "checkout-scratch", "notes", "more.txt"), "utf8"), "x\n");
  assert.deepEqual(
    LENSES.map((lens) => readFileSync(join(dir, `judge-${lens}.json`), "utf8")),
    results,
  );
  assert.ok(LENSES.every((lens) => !existsSync(join(dir, `redo-${lens}.txt`))));
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).state, "halt");
});

// Git lists an untracked nested repository as one folder entry, not its files.
test("E1: a judge's nested git folder beside a plain scratch file leaves the checkout whole", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  mkdirSync(join(repo, "nested"));
  git(join(repo, "nested"), ["init", "-q"]);
  writeFileSync(join(repo, "nested", "inner.txt"), "y\n");
  review(["judged", `--dir=${dir}`]);
  assert.equal(stageOf(dir, "judge").state, "ready");
  assert.equal(git(repo, ["status", "--porcelain", "--untracked-files=all"]), "");
  assert.equal(readFileSync(join(dir, "checkout-scratch", "nested", "inner.txt"), "utf8"), "y\n");
  assert.ok(existsSync(join(dir, "checkout-scratch", "nested", ".git")));
  assert.equal(readFileSync(join(dir, "checkout-scratch", "added_list.tmp"), "utf8"), "a.mjs\n");
});

test("Keeps: a judge that changes a tracked file in the checkout still stops the review", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, CITED), "changed\n");
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /a judge changed a tracked file in the checkout: M cited\.txt/u);
  assert.equal(review(["merge-plan", `--dir=${dir}`]).state, "halt");
});

test("Keeps: a judge that stages a new file in the checkout still stops the review", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "staged.txt"), "x\n");
  git(repo, ["add", "staged.txt"]);
  review(["judged", `--dir=${dir}`]);
  assert.match(stageOf(dir, "judge").blocked, /a judge changed a tracked file in the checkout: A staged\.txt/u);
});

// E1, through to the review on GitHub: with a judge's scratch file moved out of
// the checkout, the merge round and the build go on and the review posts once.
test("E1: the review posts once a judge's scratch file has left the checkout", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  review(["judged", `--dir=${dir}`]);
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).state, "halt");
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "ready");
  const gh = fakeGh(dir, [
    ["--method POST repos/o/r/pulls/7/reviews", JSON.stringify({ id: 55, html_url: POSTED })],
    ["pulls/7/reviews", "[[]]"],
    ["pulls/7/comments", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: HEAD } })],
  ]);
  const prep = prepFile(dir, { state: "ready", dir, head: HEAD, summary: "" });
  const post = review(["post", `--prep=${prep}`, "--repository=o/r", "--pr=7"], gh.env);
  assert.equal(post.outcome, "advanced");
  assert.match(post.summary, new RegExp(POSTED, "u"));
  const writes = gh.calls().filter(({ args }) => args.includes("--method"));
  assert.equal(writes.length, 1, "the review is posted once");
  assert.equal(writes[0].args[3], "repos/o/r/pulls/7/reviews");
  assert.equal(JSON.parse(writes[0].files["--input"]).commit_id, HEAD);
  assert.equal(git(repo, ["status", "--porcelain", "--untracked-files=all"]), "");
});

// Archon's guard cannot tell which of four parallel nodes changed the tree, so
// a judge that declared it failed all four when one wrote a scratch file.
test("E1: no judge node declares the checkout guard that fails all four together", () => {
  const text = readFileSync(join(HERE, "..", "..", "archon-pbi-review-judge", "pbi-review-judge.yaml"), "utf8");
  assert.equal(text.match(/^ +- id: judge-(?!plan)/gmu).length, 4);
  assert.doesNotMatch(text, /^\s+mutates_checkout:/mu);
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

// Exit 3 is review-findings.mjs refusing its flags; with flags it accepts, an
// empty plugin list fails later, at the quality-guard lookup.
test("prep's scan hands review-pr the merge base in flags its scan accepts", (t) => {
  const dir = scratch(t);
  const registry = join(dir, "plugins.json");
  writeFileSync(registry, "[]");
  const base = "b".repeat(40);
  const args = scanArgs({ registry, repo: dir, dir, base });
  assert.ok(args.includes("--client=codex"));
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
  const args = ["api", "--method", "POST", "repos/o/r/pulls/7/reviews", "--input", "payload.json"];
  assert.throws(() => post.gh(args), /^Error: gh: Server Error \(HTTP 502\)$/u);
  assert.equal(post.calls.length, 1);
});

test("typed replies derive slots from the plan and keep validated peers on a bad reply", (t) => {
  const { dir } = judgeDir(t);
  review(["judge-plan", `--dir=${dir}`]);
  const answers = lensAnswers(dir);
  for (const lens of LENSES) {
    const result = readFileSync(join(dir, `judge-${lens}.json`), "utf8");
    const reply = { outcome: "written", result, answers: answers[lens].map(answer => ({ ...answer, slot: "wrong" })) };
    const saved = spawnSync(process.execPath, [join(HERE, "review.mjs"), "save-judge", `--dir=${dir}`, `--lens=${lens}`],
      { input: JSON.stringify(reply), encoding: "utf8" });
    assert.equal(saved.status, 0, saved.stderr);
    assert.deepEqual(readJson(answersFile(dir, lens)), answers[lens]);
  }
  assert.throws(() => saveJudge({ dir, lens: "../escape" }, {}), /Unknown review lens/);
  const design = readFileSync(join(dir, "judge-design.json"), "utf8");
  saveJudge({ dir, lens: "design" }, { outcome: "written", result: design, answers: [] });
  assert.deepEqual(review(["judged", `--dir=${dir}`]).redo, ["design"]);
  saveJudge({ dir, lens: "design" }, { outcome: "written", result: design, answers: answers.design });
  assert.equal(review(["judged", `--dir=${dir}`]).state, "ready");
});

test("legacy PowerShell answer envelopes preserve citations and cannot hide duplicate ids", (t) => {
  const { dir } = judgeDir(t);
  const file = answersFile(dir, "reliability");
  const value = readJson(file);
  writeFileSync(file, JSON.stringify({ value, Count: value.length }));
  assert.equal(review(["judged", `--dir=${dir}`]).state, "ready");
  writeFileSync(file, JSON.stringify([...value, value[0]]));
  assert.match(review(["judged", `--dir=${dir}`]).blocked, /duplicate answer/);
});

test("restarting prep at the same head and base retains first-pass evidence", (t) => {
  const root = scratch(t);
  const repo = initRepo(t);
  writeFileSync(join(repo, "a.txt"), "a");
  commitAll(repo, "first");
  const head = git(repo, ["rev-parse", "HEAD"]);
  const ref = git(repo, ["branch", "--show-current"]);
  git(repo, ["remote", "add", "origin", "."]);
  const dir = join(root, `review-pr-7-${head.slice(0, 12)}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready", summary: "prior prep" }));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ pullRequest: 7, head, base: head, root: repo }));
  const artifacts = new Map([
    ["stage-plan.json", "durable plan"],
    ["unified0.diff", "durable diff"],
    ["scan.json", "durable scan"],
    ["pbi.json", "durable issue"],
    ["sub-issues.json", "durable child issues"],
    ["git-facts.txt", "durable Git facts"],
  ]);
  for (const [name, contents] of artifacts) {
    writeFileSync(join(dir, name), contents);
  }
  const gh = fakeGh(root, [
    ["pulls/7/reviews", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: head }, base: { ref } })],
  ]);
  const result = review(["prep", "--repository=o/r", "--pr=7", "--issue=9", `--repo=${repo}`, `--root=${root}`], gh.env);
  assert.equal(result.state, "ready", result.blocked);
  assert.equal(result.summary, "prior prep");
  for (const [name, contents] of artifacts) {
    assert.equal(readFileSync(join(dir, name), "utf8"), contents, name);
  }
});
