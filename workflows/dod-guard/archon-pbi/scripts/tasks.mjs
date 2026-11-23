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

export function planOf(task, body) {
  const heading = HEADING.exec(body);
  if (heading?.[1] !== task) {
    throw new Error(`comment for ${task} is not headed "## Step plan: ${task}"`);
  }
  return { id: task, tier: STANDARD.test(body) ? "standard" : "cheap", attempts: [], done: false };
}

export function newState({ issue, branch, tasks }) {
  if (tasks.length === 0) {
    throw new Error(`#${issue} has no task to implement`);
  }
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

export function nextTask(state) {
  const task = state.tasks.find(({ done }) => !done);
  if (!task) {
    return { state: "done" };
  }
  const model = LADDERS[task.tier][task.attempts.length];
  const failures = failureRecord(task);
  if (!model) {
    return {
      state: "blocked",
      task: task.id,
      blocked: `${task.id} failed on every tier: ${failures.replaceAll("\n", "; ")}`,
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
    return { problem: `changed paths the plan does not name: ${stray.join(", ")}` };
  }
  return { paths: changed };
}

// `problem` is what the workflow's own check found after the session ended
// (wrong branch, uncommitted paths); it overrides a session that reported done.
export function recordAttempt(state, { task: id, model, outcome, summary, problem }) {
  const task = state.tasks.find((candidate) => candidate.id === id);
  if (!task) {
    throw new Error(`no task ${id} in the state`);
  }
  const done = outcome === "done" && !problem;
  const attempt = { model, outcome: done ? "done" : "failed", summary: problem ? `${problem}. ${summary}` : summary };
  const tasks = state.tasks.map((candidate) =>
    candidate === task ? { ...task, done, attempts: [...task.attempts, attempt] } : candidate,
  );
  return { ...state, tasks };
}
