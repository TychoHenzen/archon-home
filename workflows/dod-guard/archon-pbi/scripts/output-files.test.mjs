// Every workflow node that hands a session's or the resolver's output to a
// script does it through a file in the run's folder (archon-home #123), so a
// long report never fails the run with "Argument list too long" (Windows
// refuses a command line over 32,767 characters), and a resolver answer
// reaches act exactly as written. Each test runs the node's own bash text
// from the workflow (testing/nodes.mjs) on an output over 40,000 characters.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { newState, planOf } from "./tasks.mjs";
import { bashOf, quoted, runNode, runScript, spilled } from "./testing/nodes.mjs";

const STEP = "archon-pbi-step/pbi-step.yaml";
const TASK = "archon-pbi-task/pbi-task.yaml";
const TDD = "archon-pbi-tdd-example/pbi-tdd-example.yaml";
const INTERVIEW = "archon-quick-pbi-interview/quick-pbi-interview.yaml";
const REFINE = "archon-quick-pbi-refine/quick-pbi-refine.yaml";

// Text over 40,000 characters, made of `sentence` repeated.
const over40k = (sentence) => sentence.repeat(Math.ceil(40_001 / sentence.length)).trim();

// A run's artifacts folder with the subfolders the earlier nodes made.
function artifacts(t, ...folders) {
  const dir = scratch(t, "node-run-");
  for (const folder of folders) {
    mkdirSync(join(dir, folder), { recursive: true });
  }
  return dir;
}

// E1
test("the fit node decides on a 40,000-character assessment", (t) => {
  const dir = artifacts(t, "pbi");
  const reason = over40k("The review found the gate still failing on the render check. ");
  const assess = JSON.stringify({ owner: "complete-pr", pull_request: 7, branch: "codex/5-x", finding_ids: "", reason });
  const run = runNode({
    file: STEP,
    id: "fit",
    dir,
    substitutions: {
      "$assess.output": spilled(assess, join(dir, "assess.txt")),
      "$route.output.issue": "5",
      "$route.output.reviewed": "false",
      "$route.output.build": quoted("plan"),
      "$INPUTS.queue": quoted("merge"),
    },
  });
  assert.equal(run.status, 0, run.stderr);
  const decided = JSON.parse(run.stdout);
  assert.deepEqual([decided.owner, decided.reason], ["complete-pr", reason]);
});

// E2
test("the review node posts from a 40,000-character prep", (t) => {
  const dir = artifacts(t, "pbi");
  const summary = over40k("review u is already posted at abc: APPROVE, with every finding listed. ");
  const prep = JSON.stringify({ state: "exists", dir: "", head: "", summary });
  const post = (output) =>
    runNode({
      file: STEP,
      id: "review",
      dir,
      substitutions: {
        "$review-prep.output": output,
        "$pick.output.pull_request": "7",
        "$INPUTS.repository": quoted("o/r"),
      },
    });
  const run = post(spilled(prep, join(dir, "prep.txt")));
  assert.equal(run.status, 0, run.stderr);
  const posted = JSON.parse(run.stdout);
  assert.deepEqual([posted.outcome, posted.summary], ["advanced", summary]);
  const skipped = post("");
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal(JSON.parse(skipped.stdout).blocked, "review-pr's prep never ran");
});

// E3
test("keep-resolve writes the resolver's 40,000-character answer byte for byte", (t) => {
  const dir = artifacts(t, "pbi");
  const reason = over40k("Wait  for   the render check *  to pass,    then   retry. ");
  const answer = JSON.stringify({ act: "hold", owner: "", note: "", waits_on: "", moves_to: "", question: "", reason });
  assert.ok(answer.length > 40_000);
  // A file for the glob to find, since a `*` that matches nothing stays a `*`.
  writeFileSync(join(dir, "pbi", "somefile"), "x");
  const keep = (name, substitutions) => {
    const run = runNode({ file: STEP, id: "keep-resolve", dir, cwd: join(dir, "pbi"), substitutions });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    return readFileSync(join(dir, "pbi", "resolved.json"), "utf8");
  };
  assert.equal(keep("spilled", { "$resolve.output": spilled(answer, join(dir, "answer.txt")) }), answer);
  assert.equal(keep("inline", { "$resolve.output": quoted(answer) }), answer);
});

// The harness itself: the bare form keep-resolve replaced corrupts a spilled
// answer, so the test above fails on the old node.
test("a bare spilled answer loses its spaces and expands its star, as keep-resolve's old text did", (t) => {
  const dir = artifacts(t, "pbi");
  writeFileSync(join(dir, "pbi", "somefile"), "x");
  const answer = JSON.stringify({ reason: "Wait  for   the check *  to pass." });
  const script = `printf '%s' $resolve.output > "$ARTIFACTS_DIR/pbi/resolved.json"`;
  const substitutions = { "$resolve.output": spilled(answer, join(dir, "answer.txt")) };
  const run = runScript({ script, substitutions, dir, cwd: join(dir, "pbi") });
  assert.equal(run.status, 0, run.stderr);
  const written = readFileSync(join(dir, "pbi", "resolved.json"), "utf8");
  assert.notEqual(written, answer);
  assert.match(written, /somefile/u);
  assert.doesNotMatch(written, / {2}/u);
});

// E4
test("the task record node records a 40,000-character report", (t) => {
  const repo = initRepo(t, "node-record-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  git(repo, ["switch", "-q", "-c", "codex/3-x"]);
  const tasks = scratch(t, "node-record-tasks-");
  writeFileSync(join(tasks, "task-1.md"), "## Step plan: task-1\nCommit: fix: change a (#3)\nFile: a.txt\n");
  const state = newState({ issue: 3, branch: "codex/3-x", tasks: [planOf("task-1", "## Step plan: task-1\n")] });
  writeFileSync(join(tasks, "state.json"), JSON.stringify(state));
  writeFileSync(join(repo, "a.txt"), "two\n");
  const summary = over40k("Changed a.txt and checked the gate after every edit. ");
  const report = JSON.stringify({ outcome: "done", summary });
  const run = runNode({
    file: TASK,
    id: "record",
    dir: scratch(t, "node-record-run-"),
    cwd: repo,
    substitutions: {
      "$INPUTS.dir": quoted(tasks.replaceAll("\\", "/")),
      "$next.output.task": quoted("task-1"),
      "$next.output.model": quoted("small"),
      "$attempt.output": spilled(report, join(tasks, "report.txt")),
    },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { task: "task-1", outcome: "done", problem: "" });
  const [task] = JSON.parse(readFileSync(join(tasks, "state.json"), "utf8")).tasks;
  assert.deepEqual([task.done, task.attempts[0].summary], [true, summary]);
  assert.equal(git(repo, ["log", "-1", "--format=%s"]), "fix: change a (#3)");
});

// E6
test("the render finish node answers from 40,000 characters of sessions", (t) => {
  const repo = initRepo(t, "node-render-");
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll(repo);
  const dir = artifacts(t, "pbi/render/7");
  const state = { issue: 7, repository: "o/r", repo, head: git(repo, ["rev-parse", "HEAD"]), baseDir: join(dir, "base"), toolDir: join(dir, "tool"), examples: [] };
  writeFileSync(join(dir, "pbi", "render", "7", "state.json"), JSON.stringify(state));
  const finish = (sessions) => {
    const run = runNode({
      file: STEP,
      id: "render-finish",
      dir,
      cwd: repo,
      substitutions: {
        "$look-result.output": spilled(JSON.stringify({ gate: "ready", ...sessions }), join(dir, "sessions.txt")),
        "$pick.output.issue": "7",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const blocked = over40k("The game would not start on the base, so no frame was rendered. ");
  const stopped = finish({ show: { outcome: "blocked", blocked, unblocks_when: "Fix the start.", summary: "s" }, look: null });
  assert.deepEqual([stopped.outcome, stopped.blocked, stopped.unblocks_when], ["blocked", blocked, "Fix the start."]);
  // The sessions are read whole, and the check goes on to the frames, which this run never rendered.
  const summary = over40k("The show session rendered every shot of every example. ");
  const looked = finish({ show: { outcome: "advanced", summary }, look: { examples: [], summary } });
  assert.equal(looked.outcome, "blocked");
  assert.match(looked.blocked, /^#7's render check stopped: The show session never rendered any frames\.$/u);
});

// E7
test("both quick-pbi settles settle a 40,000-character result", (t) => {
  const dir = artifacts(t, "quick-pbi");
  const summary = over40k("The pass researched the repository and wrote everything down. ");
  const output = JSON.stringify({ state: "done", questions: "", blocked: "", unblocks_when: "", summary });
  writeFileSync(
    join(dir, "quick-pbi", "pbi.md"),
    "# Add dark mode\n\n## Idea\n\nA dark theme.\n\n## Context\n\n### Request\n\n> dark mode\n",
  );
  const settle = (file, session) => {
    const substitutions = {
      "$round.output.final": "false",
      [`$${session}.output`]: spilled(output, join(dir, `${session}.txt`)),
    };
    const run = runNode({ file, id: "settle", dir, substitutions });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const interview = settle(INTERVIEW, "interview");
  assert.deepEqual([interview.state, interview.summary], ["done", summary]);
  const refine = settle(REFINE, "refine");
  assert.deepEqual([refine.state, refine.summary], ["done", summary]);
});

// E8, and the nodes E5 names: archon validate warns when a node holds a bare
// `$node.output`, and a session's output reaches a script's command line
// through a variable as well. The nodes that take a session's or the
// resolver's output assign it whole, and use the variable only to write the
// file the script reads.
const NAMED = [
  [STEP, "fit"],
  [STEP, "review"],
  [STEP, "keep-resolve"],
  [STEP, "render-finish"],
  [TASK, "record"],
  [TDD, "check"],
  [INTERVIEW, "settle"],
  [REFINE, "settle"],
];

test("no named node passes an output as a command-line argument or a bare word", () => {
  for (const [file, id] of NAMED) {
    const lines = bashOf(file, id).split("\n");
    const where = `${file} ${id}`;
    for (const line of lines.filter((text) => /\$[A-Za-z][\w-]*\.output/u.test(text))) {
      assert.match(line, /^[a-z_]+=\$[A-Za-z][\w-]*\.output(?:\.\w+)*$/u, `${where}: ${line}`);
    }
    const whole = lines.flatMap((line) => /^([a-z_]+)=\$[A-Za-z][\w-]*\.output$/u.exec(line)?.[1] ?? []);
    assert.ok(whole.length > 0, `${where} assigns no whole output`);
    for (const name of whole) {
      const uses = lines.filter((line) => new RegExp(`\\$${name}\\b`, "u").test(line));
      assert.ok(uses.length > 0, `${where} never uses ${name}`);
      for (const line of uses) {
        assert.match(line, new RegExp(`^printf '%s' "\\$${name}" > "\\$[A-Za-z_]+/[^"]+"$`, "u"), `${where}: ${line}`);
      }
    }
  }
});
