// The next-ticket task loop: one fresh session per step plan, on the tier the
// plan names, climbing standards/model-routing.md "Escalation" one rung per
// repeated failure. The state is a plain object the workflow keeps in its
// artifacts folder; these functions never touch the disk.

const HEADING = /^## Step plan: (\S+)\s*$/mu;
const STANDARD = /^Tier: standard\s*$/mu;

// Each rung runs twice (the run and its one same-tier send-back), except the
// strong rung, which is escalation's last attempt. The skipped codex-advisor
// question is a Claude Code skill no Archon session has.
const LADDERS = {
  cheap: ["small", "small", "medium", "medium", "large"],
  standard: ["medium", "medium", "large"],
};

// ~/.archon/config.yaml's tiers, named the way a reader of a park comment knows them.
const MODEL_NAMES = { small: "haiku", medium: "sonnet", large: "opus" };

export function planOf(task, body) {
  const heading = HEADING.exec(body);
  if (heading?.[1] !== task) {
    throw new Error(`comment for ${task} is not headed "## Step plan: ${task}"`);
  }
  return { id: task, tier: STANDARD.test(body) ? "standard" : "cheap", attempts: [], done: false };
}

// An empty task list is valid: every task is delivered, but no pushed handoff
// names the branch's head, so the loop runs nothing and finish rebinds.
export function newState({ issue, branch, tasks }) {
  const ids = new Set(tasks.map(({ id }) => id));
  if (ids.size !== tasks.length) {
    throw new Error(`#${issue} lists a task twice`);
  }
  return { issue, branch, tasks };
}

function failureRecord(task) {
  return task.attempts
    .map((attempt, index) => `attempt ${index + 1} on ${attempt.model}: ${attempt.summary}`)
    .join("\n");
}

// Names at most `shown` paths, so a long list stays one readable line.
function someOf(paths, shown = 5) {
  const listed = paths.slice(0, shown).join(", ");
  return paths.length > shown ? `${listed} and ${paths.length - shown} more` : listed;
}

// What refine needs to correct a plan, and what a reader needs to follow it.
function planDefect(task) {
  const last = task.attempts.at(-1);
  if (last.stray.length === 0) {
    return `The step plan for ${task.id} cannot be carried out as written: ${last.summary}`;
  }
  return (
    `The step plan for ${task.id} does not list every file the change has to touch, ` +
    `so the workflow refuses to commit the work. Two attempts in a row had to change files ` +
    `the plan leaves out: ${someOf(last.stray)}. The plan's File: lines must name all of them: ` +
    last.stray.join(", ")
  );
}

export function nextTask(state) {
  const task = state.tasks.find(({ done }) => !done);
  if (!task) {
    return { state: "done" };
  }
  if (task.attempts.at(-1)?.outcome === "plan-defect") {
    return { state: "plan-defect", task: task.id, blocked: planDefect(task) };
  }
  const model = LADDERS[task.tier][task.attempts.length];
  const failures = failureRecord(task);
  if (!model) {
    const tried = task.attempts
      .map((attempt, index) => `attempt ${index + 1} (${MODEL_NAMES[attempt.model] ?? attempt.model}): ${attempt.summary}`)
      .join("; ");
    return {
      state: "blocked",
      task: task.id,
      blocked:
        `Every attempt to implement ${task.id}, one of the issue's step plans, failed, ` +
        `the later ones on stronger models. What each attempt reported: ${tried}`,
    };
  }
  const agent = model === "small" ? "stage-cheap" : "stage-standard";
  return { state: "run", task: task.id, model, agent, attempt: task.attempts.length + 1, failures };
}

const COMMIT = /^[ \t]*Commit:[ \t]*(\S.*?)[ \t]*$/mu;

// refine-backlog-item gives each plan a `Commit: <subject>` line. A plan
// written before that line existed gets the task and issue alone: the
// worker's report is evidence, not a commit subject.
export function commitSubject(body, { task, issue }) {
  return COMMIT.exec(body)?.[1] ?? `${task} for #${issue}`;
}

// step-by-step's stray-path rule: a task may change only the files its plan
// names. Returns the paths to commit, or the problem that fails the attempt.
export function commitPlan({ branch, expected, changed, planFiles }) {
  if (branch !== expected) {
    return { problem: `the checkout is on ${branch || "a detached HEAD"}, not ${expected}` };
  }
  const owned = new Set(planFiles);
  const stray = changed.filter((path) => !owned.has(path));
  if (stray.length > 0) {
    return { problem: `changed paths the plan does not name: ${stray.join(", ")}`, stray };
  }
  return { paths: changed };
}

// The attempt's outcome. A worker that says the plan cannot be carried out
// is a plan defect. So is a second stray-path refusal in a row: two sessions
// both needing files the plan leaves out points at the plan, and a stronger
// model would only need them too.
// ASSUMPTION: two stray refusals in a row are a plan defect even when the two
// stray lists differ; #477's five attempts all needed the same rename targets.
function judged({ outcome, problem, stray }, previous) {
  if (outcome === "plan-defect") {
    return "plan-defect";
  }
  if (outcome !== "done" || problem) {
    return stray.length > 0 && previous?.stray?.length > 0 ? "plan-defect" : "failed";
  }
  return "done";
}

// `problem` is what the workflow's own check found after the session ended
// (wrong branch, uncommitted paths); it overrides a session that reported done.
// `stray` lists the paths the plan does not name, empty when none.
export function recordAttempt(state, { task: id, model, outcome, summary, problem, stray = [] }) {
  const task = state.tasks.find((candidate) => candidate.id === id);
  if (!task) {
    throw new Error(`no task ${id} in the state`);
  }
  const verdict = judged({ outcome, problem, stray }, task.attempts.at(-1));
  const done = verdict === "done";
  const attempt = { model, outcome: verdict, stray, summary: problem ? `${problem}. ${summary}` : summary };
  const tasks = state.tasks.map((candidate) =>
    candidate === task ? { ...task, done, attempts: [...task.attempts, attempt] } : candidate,
  );
  return { ...state, tasks };
}
