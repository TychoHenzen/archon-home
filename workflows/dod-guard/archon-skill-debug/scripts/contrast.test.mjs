// The contrastive mode: pick a stage's newest clean and rework run from a
// stand-in archon.db, pull both traces, and check and report the comparison.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { contrast, pair, stageRuns, VERDICTS } from "./debug.mjs";

const DEBUG = fileURLToPath(new URL("./debug.mjs", import.meta.url));
const SCHEMA = [
  "create table remote_agent_codebases (id text primary key, name text not null)",
  "create table remote_agent_workflow_runs (id text primary key, workflow_name text not null, " +
    "codebase_id text, metadata text default '{}')",
  "create table remote_agent_workflow_events (id text primary key, workflow_run_id text not null, " +
    "event_order integer, event_type text not null, step_name text, data text default '{}', created_at text)",
];

// A stand-in archon.db with the tables and columns the mode reads, filled
// from { runs: [{ id, workflow, inputs }], events: [...] }.
function archonDb(t, { runs, events }) {
  const path = join(scratch(t, "contrast-"), "archon.db");
  const db = new DatabaseSync(path);
  for (const statement of SCHEMA) {
    db.exec(statement);
  }
  db.prepare("insert into remote_agent_codebases values ('cb1', 'o/r')").run();
  for (const run of runs) {
    db.prepare("insert into remote_agent_workflow_runs values (?, ?, 'cb1', ?)").run(
      run.id,
      run.workflow,
      JSON.stringify({ inputs: run.inputs ?? {} }),
    );
  }
  events.forEach((event, i) => {
    db.prepare("insert into remote_agent_workflow_events values (?, ?, ?, 'node_completed', ?, ?, ?)").run(
      `e${i + 1}`,
      event.run,
      i + 1,
      event.step,
      JSON.stringify(event.data),
      event.at,
    );
  });
  db.close();
  return path;
}

const loop = (...passes) => passes.map(([groupId, iteration]) => ({ groupId, iteration }));

// A pick that names the issue its loop pass took, as the pbi queues' do.
function pick(run, at, issue, loopPath) {
  const output = JSON.stringify({ state: "picked", issue });
  return {
    run,
    step: "roots.pick",
    at,
    data: { node: { id: "pick", kind: "exec" }, invocation: { loopPath }, node_output: output },
  };
}

// One completion of the stage's agent node, shaped as Archon records it.
function stage(run, at, { session, outcome, loopPath = [], step = "roots.steps.root__refine-spec", composed = true }) {
  const node = composed
    ? { id: "root__refine-spec", kind: "agent", composed: { nodeId: "refine-spec", workflow: "pbi-step" } }
    : { id: step.split(".").pop(), kind: "agent" };
  const declared = { outcome, summary: `${session} ${outcome}` };
  return {
    run,
    step,
    at,
    data: {
      node,
      invocation: { startedAt: `${at.replace(" ", "T")}.000Z`, loopPath, checkoutStart: { commit: "c0ffee" } },
      type: "agent",
      provider: "claude",
      effort: "high",
      model_usage: { requested: "opus", resolved: `model-of-${session}` },
      cost_usd: 0.8278413,
      tokens: { input: 799589, output: 12310, cacheRead: 734232, cacheWrite: 54251 },
      num_turns: 19,
      node_output: JSON.stringify(declared),
      structured_output: declared,
      session_id: session,
    },
  };
}

// E1's runs: #45 stopped blocked and ran a second time, #50 ran once and
// advanced, and #44 ran once, earlier. A stage in a loop pass that names no
// issue is left out.
const E1 = {
  runs: [
    { id: "run-c", workflow: "pbi-refine-queue" },
    { id: "run-a", workflow: "pbi-refine-queue" },
    { id: "run-b", workflow: "pbi", inputs: { issue: "45" } },
    { id: "run-d", workflow: "pbi-refine-queue" },
  ],
  events: [
    pick("run-c", "2026-12-01 08:50:00", 44, loop(["roots", 1])),
    stage("run-c", "2026-12-01 09:00:00", {
      session: "s44",
      outcome: "advanced",
      loopPath: loop(["roots", 1], ["steps", 1]),
    }),
    stage("run-c", "2026-12-01 09:20:00", {
      session: "s-none",
      outcome: "advanced",
      loopPath: loop(["roots", 2], ["steps", 1]),
    }),
    pick("run-a", "2026-12-01 09:55:00", 45, loop(["roots", 1])),
    stage("run-a", "2026-12-01 10:00:00", {
      session: "s45a",
      outcome: "blocked",
      loopPath: loop(["roots", 1], ["steps", 1]),
    }),
    stage("run-b", "2026-12-01 11:00:00", {
      session: "s45b",
      outcome: "advanced",
      step: "refine-spec",
      composed: false,
    }),
    pick("run-d", "2026-12-01 11:55:00", 50, loop(["roots", 1])),
    stage("run-d", "2026-12-01 12:00:00", {
      session: "s50",
      outcome: "advanced",
      loopPath: loop(["roots", 1], ["steps", 1]),
      composed: false,
    }),
  ],
};

const ROWS = [
  {
    id: "r1",
    component: "model",
    changed: "Run 2 ran on another model.",
    observed: "Run 2 skipped the readback.",
    where: "run 1 steps 2-3, run 2 steps 4-6",
    verdict: "confounded",
  },
  {
    id: "r2",
    component: "the stage's brief",
    changed: "Run 2 used an older brief.",
    observed: "Run 2 never read the issue back.",
    where: "run 2 step 5",
    verdict: "hurt",
  },
  {
    id: "r3",
    component: "the issue's text",
    changed: "Different issues.",
    observed: "Both read the issue first.",
    where: "run 1 step 1, run 2 step 1",
    verdict: "no observed effect",
  },
];
const LESSON = {
  cue: "A stage that writes to GitHub, then declares.",
  change: "Read the text back before declaring.",
  component: "the stage's brief",
  evidence: ["r1", "r2"],
  confidence: "medium",
};

function bashRecord(command) {
  return { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } };
}

// Claude Code transcripts named after their sessions: a prompt, then `tools`
// Bash steps each.
function transcripts(t, sessions) {
  const root = scratch(t, "contrast-");
  mkdirSync(join(root, "proj"), { recursive: true });
  for (const [session, tools] of Object.entries(sessions)) {
    const prompt = {
      type: "user",
      message: { content: `Refine the issue (${session}).` },
      timestamp: "2026-12-01T10:00:00Z",
    };
    const steps = Array.from({ length: tools }, (_, i) => bashRecord(`echo ${session} step ${i + 1}`));
    writeFileSync(
      join(root, "proj", `${session}.jsonl`),
      `${[prompt, ...steps].map((r) => JSON.stringify(r)).join("\n")}\n`,
    );
  }
  const before = process.env.SKILL_DEBUG_TRANSCRIPTS;
  process.env.SKILL_DEBUG_TRANSCRIPTS = root;
  t.after(() => {
    if (before === undefined) {
      delete process.env.SKILL_DEBUG_TRANSCRIPTS;
    } else {
      process.env.SKILL_DEBUG_TRANSCRIPTS = before;
    }
  });
  return root;
}

test("E1: the pair is the newest clean run and the newest rework run, with archon.db's spend, and starts nothing", (t) => {
  const db = archonDb(t, E1);
  transcripts(t, { s44: 2, s45a: 5, s45b: 2, s50: 3 });
  assert.deepEqual(
    stageRuns({ db, stage: "refine-spec" }).map((run) => [run.issue, run.session, run.outcome]),
    [
      [44, "s44", "advanced"],
      [45, "s45a", "blocked"],
      [45, "s45b", "advanced"],
      [50, "s50", "advanced"],
    ],
  );
  const before = readFileSync(db);
  const dir = scratch(t, "contrast-");
  const shown = pair({ dir, stage: "refine-spec", db });
  assert.match(shown, /^run 1, clean: issue #50 in o\/r, pbi-refine-queue run run-d, model-of-s50, 4 steps$/m);
  assert.match(shown, /^run 2, rework: issue #45 in o\/r, pbi-refine-queue run run-a, model-of-s45a, 6 steps$/m);
  const { runs } = JSON.parse(readFileSync(join(dir, "pair.json"), "utf8"));
  assert.deepEqual(
    runs.map((run) => [run.k, run.kind, run.issue, run.session, run.ranAgainAt ?? null]),
    [
      [1, "clean", 50, "s50", null],
      [2, "rework", 45, "s45a", "2026-12-01 11:00:00"],
    ],
  );
  assert.match(readFileSync(join(dir, "trace-1.txt"), "utf8"), /run 1 \(clean\)[\s\S]*echo s50 step 3/);
  assert.match(readFileSync(join(dir, "trace-2.txt"), "utf8"), /run 2 \(rework\)[\s\S]*echo s45a step 5/);
  // Starts no run: the database is byte for byte what it was.
  assert.deepEqual(readFileSync(db), before);

  writeFileSync(join(dir, "contrast.json"), JSON.stringify({ rows: [ROWS[0]] }));
  const report = contrast({ dir });
  assert.match(report, /No run of the stage was started/);
  const cost = "\\$0\\.8278 \\| input 799589, output 12310, cacheRead 734232, cacheWrite 54251 \\| 19";
  assert.match(
    report,
    new RegExp(`\\| 1 \\| clean \\| #50 \\| pbi-refine-queue run-d \\| .* \\| model-of-s50 \\| ${cost} \\|`),
  );
  assert.match(
    report,
    new RegExp(`\\| 2 \\| rework \\| #45, ran again 2026-12-01 11:00 \\| .* \\| model-of-s45a \\| ${cost} \\|`),
  );
});

test("a clean run whose transcript is gone gives way to the newest clean run that has one", (t) => {
  const db = archonDb(t, E1);
  transcripts(t, { s44: 2, s45a: 5 });
  const dir = scratch(t, "contrast-");
  assert.match(pair({ dir, stage: "refine-spec", db }), /^run 1, clean: issue #44 /m);
});

function pairFails(t, dataset) {
  const db = archonDb(t, dataset);
  const dir = scratch(t, "contrast-");
  const result = spawnSync(process.execPath, [DEBUG, "pair", `--dir=${dir}`, "--stage=refine-spec", `--db=${db}`], {
    encoding: "utf8",
  });
  assert.equal(result.status, 2, result.stderr);
  // It stops before any transcript is read.
  assert.deepEqual(readdirSync(dir), []);
  return result.stderr;
}

test("E2: a stage with no rework run, or no clean run, stops the workflow naming the missing kind", (t) => {
  transcripts(t, { s44: 2, s45a: 5, s45b: 2, s50: 3 });
  const onlyClean = { runs: E1.runs, events: E1.events.filter((event) => event.data.session_id !== "s45a") };
  const noRework = pairFails(t, onlyClean);
  assert.match(
    noRework,
    /stage refine-spec has no rework run \(one after which the stage ran again on the same issue\) to compare against/,
  );
  assert.doesNotMatch(noRework, /no clean run/);

  const blocked = (event) =>
    event.data.session_id === "s45b"
      ? stage("run-b", event.at, { session: "s45b", outcome: "blocked", step: "refine-spec", composed: false })
      : event;
  const onlyRework = {
    runs: E1.runs,
    events: E1.events.filter((event) => ["run-a", "run-b"].includes(event.run)).map(blocked),
  };
  const noClean = pairFails(t, onlyRework);
  assert.match(
    noClean,
    /stage refine-spec has no clean run \(one that declared advanced and never ran again on its issue\) to compare against/,
  );
  assert.doesNotMatch(noClean, /no rework run/);

  assert.match(pairFails(t, { runs: [], events: [] }), /has no clean run .* and no rework run .* records 0 runs/);
});

// A pair as the pair step writes it: run 1 has 4 steps and run 2 has 6.
function paired(t, comparison) {
  const dir = scratch(t, "contrast-");
  const run = (k, kind, steps) => ({
    k,
    kind,
    steps,
    issue: 50 + k,
    repository: "o/r",
    workflow: "w",
    runId: `run-${k}`,
  });
  writeFileSync(
    join(dir, "pair.json"),
    JSON.stringify({ stage: "refine-spec", runs: [run(1, "clean", 4), run(2, "rework", 6)] }),
  );
  writeFileSync(join(dir, "contrast.json"), JSON.stringify(comparison));
  return dir;
}

function whatDiffered(report) {
  const section = report.split("### What differed")[1].split("### Lesson")[0];
  return section.split("\n").filter((line) => line.startsWith("| r"));
}

test("E3: a row whose verdict is outside the four rejects the comparison by name; valid rows are one table row per component", (t) => {
  const maybe = { ...ROWS[1], verdict: "maybe" };
  assert.throws(
    () => contrast({ dir: paired(t, { rows: [ROWS[0], maybe] }) }),
    (error) =>
      error.message.includes(
        `row r2 (the stage's brief) has verdict "maybe", which is not one of: ${VERDICTS.join(", ")}`,
      ),
  );
  assert.deepEqual(VERDICTS, ["helped", "hurt", "no observed effect", "confounded"]);
  assert.throws(
    () => contrast({ dir: paired(t, { rows: [{ ...ROWS[0], where: "run 2 steps 5-9" }] }) }),
    /row r1 \(model\) cites steps 5-9 of run 2, which has 6/,
  );
  assert.throws(
    () => contrast({ dir: paired(t, { rows: [ROWS[0], { ...ROWS[1], component: "Model" }] }) }),
    /row r2 \(Model\) is a second row for component "Model"/,
  );

  const report = contrast({ dir: paired(t, { rows: ROWS }) });
  assert.deepEqual(whatDiffered(report), [
    "| r1 | model | Run 2 ran on another model. | Run 2 skipped the readback. | run 1 steps 2-3, run 2 steps 4-6 | confounded |",
    "| r2 | the stage's brief | Run 2 used an older brief. | Run 2 never read the issue back. | run 2 step 5 | hurt |",
    "| r3 | the issue's text | Different issues. | Both read the issue first. | run 1 step 1, run 2 step 1 | no observed effect |",
  ]);
});

test("E4: a lesson whose cited rows are all confounded is not written, and the report says why", (t) => {
  const dir = paired(t, { rows: ROWS, lessons: [{ ...LESSON, component: "model", evidence: ["r1"] }] });
  const report = contrast({ dir });
  assert.equal(whatDiffered(report).length, 3);
  assert.match(report, /No lesson was written, because every row behind it is confounded: r1 \(model\)\./);
  assert.doesNotMatch(report, /- Cue:/);
  assert.equal(readFileSync(join(dir, "contrast.md"), "utf8"), report);
});

test("E5: a second lesson, or a lesson missing one of its parts, is rejected by name; a valid lesson shows all four", (t) => {
  assert.throws(
    () => contrast({ dir: paired(t, { rows: ROWS, lessons: [LESSON, LESSON] }) }),
    /the comparison wrote 2 lessons; a comparison writes at most one lesson/,
  );
  const parts = {
    cue: "the lesson has no cue: a cue, the kind of situation it applies to",
    change: "the lesson has no change: the change to make",
    component: "the lesson has no component: the component the change concerns",
    evidence: "the lesson has no evidence: evidence citing the rows behind it",
    confidence: "the lesson has no confidence: a confidence",
  };
  for (const [part, message] of Object.entries(parts)) {
    const lesson = { ...LESSON, [part]: part === "evidence" ? [] : "" };
    assert.throws(
      () => contrast({ dir: paired(t, { rows: ROWS, lessons: [lesson] }) }),
      (error) => error.message.includes(message),
      part,
    );
  }
  assert.throws(
    () => contrast({ dir: paired(t, { rows: ROWS, lessons: [{ ...LESSON, evidence: ["r9"] }] }) }),
    /cites row "r9", which the comparison does not have/,
  );

  const report = contrast({ dir: paired(t, { rows: ROWS, lessons: [LESSON] }) });
  assert.match(
    report,
    /- Cue: A stage that writes to GitHub, then declares\.\n- Change \(the stage's brief\): Read the text back before declaring\.\n- Evidence: rows r1, r2\n- Confidence: medium/,
  );
});

test("a comparison without lessons writes the rows and says it proposed none", (t) => {
  const report = contrast({ dir: paired(t, { rows: ROWS }) });
  assert.match(report, /The comparison proposed no lesson\./);
});
