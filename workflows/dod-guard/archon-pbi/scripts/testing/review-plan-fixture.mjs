// Shared review plan fixture and transformations.
import { cpSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dodGuardPath } from "../../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { findings, inputs } from "../review-io.mjs";
import { planRound, savePlan } from "../review-plan.mjs";

const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
const HEAD = "0909090909090909090909090909090909090909";
const FILE = "plugins/dod-guard/skills/next-ticket/scripts/handoff-proof.test.mjs";
const OTHER = "plugins/dod-guard/skills/next-ticket/scripts/handoff-proof.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const stageOf = (dir) => readJson(join(dir, "stage-plan.json"));

// A review directory after prep: the pr-909 inputs, its slots and its one
// scanner violation, S1 in FILE. `more` adds violations prep did not find.
function planDir(t, more = []) {
  const dir = realpathSync(scratch(t, "pbi-review-plan-"));
  cpSync(FIXTURE, dir, { recursive: true });
  const good = readJson(join(dir, "plan.json"));
  rmSync(join(dir, "plan.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: dir }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  const files = inputs(dir);
  findings(["slots", files.diff, files.pbi, files.subIssues, `--out=${join(dir, "slots.json")}`]);
  findings(["violations", files.scan, files.diff, `--out=${join(dir, "violations.json")}`]);
  const violations = [...readJson(join(dir, "violations.json")), ...more];
  writeFileSync(join(dir, "violations.json"), JSON.stringify(violations));
  return { dir, good };
}

const written = (plan) => ({ outcome: "written", summary: "planned", payload: JSON.stringify(plan) });
const save = (dir, reply) => JSON.parse(savePlan({ dir }, reply));
const round = (dir) => JSON.parse(planRound({ dir }));

// The fixture's plan with `change` applied to the question `id`.
function changed(plan, id, change) {
  return plan.map((entry) => ({
    ...entry,
    questions: entry.questions.map((question) => (question.id === id ? change(question) : question)),
  }));
}

const violation = (id, file, line) => ({ id, file, line, rule: "line-length", severity: "high", message: "long" });

export { FILE, OTHER, readJson, stageOf, planDir, written, save, round, changed, violation };
