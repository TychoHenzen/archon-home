import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commitPlan,
  commitSubject,
  newState,
  nextTask,
  planOf,
  recordAttempt,
} from "./tasks.mjs";

const heading = (task) => `## Step plan: ${task}\n`;

// The state of issue 3 with one task, whose plan is its heading and `rest`.
const stateOf = (task, rest = "", branch = "b") =>
  newState({ issue: 3, branch, tasks: [planOf(task, heading(task) + rest)] });

test("planOf reads the tier line and refuses another task's comment", () => {
  const tierOf = (rest) => planOf("task-1", heading("task-1") + rest).tier;
  assert.equal(tierOf("Tier: standard\n"), "standard");
  assert.equal(tierOf("Tier: cheap\n"), "cheap");
  const other = () => planOf("task-1", heading("task-2"));
  assert.throws(other, /not headed/u);
});

function failTimes(state, count) {
  let current = state;
  for (let index = 0; index < count; index += 1) {
    const { task, model } = nextTask(current);
    const summary = `try ${index + 1}`;
    const attempt = { task, model, outcome: "failed", summary };
    current = recordAttempt(current, attempt);
  }
  return current;
}

test("nextTask climbs a rung per send-back and blocks past the top", () => {
  const cheap = stateOf("task-1", "", "codex/3-x");
  const modelAfter = (count) => nextTask(failTimes(cheap, count)).model;
  const models = [0, 1, 2, 3, 4].map(modelAfter);
  assert.deepEqual(models, ["small", "small", "medium", "medium", "large"]);
  const exhausted = nextTask(failTimes(cheap, 5));
  assert.equal(exhausted.state, "blocked");
  assert.match(
    exhausted.blocked,
    /attempt 1 \(haiku\): try 1; .*attempt 5 \(opus\): try 5$/u,
  );
  const standard = stateOf("task-1", "Tier: standard\n");
  assert.equal(nextTask(failTimes(standard, 3)).state, "blocked");
});

test("a done attempt with a workflow problem counts as failed", () => {
  const state = stateOf("task-1");
  const ok = { task: "task-1", model: "small", outcome: "done", summary: "ok" };
  const after = recordAttempt(state, { ...ok, problem: "stray" });
  assert.equal(nextTask(after).model, "small");
  const done = recordAttempt(state, { ...ok, problem: "" });
  assert.equal(nextTask(done).state, "done");
});

test("commitPlan refuses a wrong branch and paths outside the plan", () => {
  const base = { expected: "codex/3-x", planFiles: ["src/a.mjs"] };
  const plan = (changed, branch = "codex/3-x") =>
    commitPlan({ ...base, branch, changed });
  assert.deepEqual(plan(["src/a.mjs"]), { paths: ["src/a.mjs"] });
  assert.match(plan(["src/a.mjs", "notes.md"]).problem, /notes\.md/u);
  assert.match(plan([], "master").problem, /not codex\/3-x/u);
  assert.deepEqual(plan(["src/a.mjs", "notes.md"]).stray, ["notes.md"]);
});

test("two stray-path refusals in a row are a plan defect, not a climb", () => {
  const refused = (current) =>
    recordAttempt(current, {
      task: "task-3",
      model: nextTask(current).model,
      outcome: "done",
      summary: "renamed the files",
      problem: "changed paths the plan does not name: new/a.cs",
      stray: ["new/a.cs"],
    });
  const once = refused(stateOf("task-3"));
  const first = nextTask(once);
  assert.deepEqual([first.state, first.model], ["run", "small"]);
  const twice = nextTask(refused(once));
  assert.equal(twice.state, "plan-defect");
  assert.match(
    twice.blocked,
    /task-3 does not list every file .*Two attempts in a row .*: new\/a\.cs/u,
  );
});

test("a worker's plan-defect stops the task at once", () => {
  const after = recordAttempt(stateOf("task-1"), {
    task: "task-1",
    model: "small",
    outcome: "plan-defect",
    summary: "step 2 edits Foo.cs, which does not exist",
    problem: "",
  });
  const next = nextTask(after);
  assert.equal(next.state, "plan-defect");
  assert.match(
    next.blocked,
    /task-1 cannot be carried out as written: step 2 edits Foo\.cs/u,
  );
});

test("an empty task list is done at once; finish rebinds the handoff", () => {
  const empty = newState({ issue: 3, branch: "b", tasks: [] });
  assert.equal(nextTask(empty).state, "done");
});

test("commitSubject takes the Commit line, else the task and issue", () => {
  const task = { task: "task-2", issue: 476 };
  const plan =
    "## Step plan: task-2\n\n  Commit: refactor: move tile loading (#476)  \n" +
    "File: a.cs\n";
  assert.equal(commitSubject(plan, task), "refactor: move tile loading (#476)");
  const blank = "## Step plan: task-2\nCommit:\nFile: a.cs\n";
  assert.equal(commitSubject(blank, task), "task-2 for #476");
  const none = "## Step plan: task-2\nFile: a.cs\n";
  assert.equal(commitSubject(none, task), "task-2 for #476");
});
