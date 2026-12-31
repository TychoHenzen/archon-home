import assert from "node:assert/strict";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dodGuardPath } from "../../../archon-shared/scripts/dod-guard.mjs";
import { commitAll, initRepo, scratch } from "../../../archon-shared/scripts/testing.mjs";
import { LENSES } from "../review-steps.mjs";
import { findings, inputs } from "../review-io.mjs";
import { review } from "./review-cli.mjs";

const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
export const HEAD = "0909090909090909090909090909090909090909";

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
export const stageOf = (dir, name) => readJson(join(dir, `stage-${name}.json`));

export const CITED = "cited.txt";

// The answers each lens's judge wrote for its own questions, by lens. Every
// answer cites the first line of a file committed in the checkout.
export function lensAnswers(dir) {
  const byLens = Object.fromEntries(LENSES.map((lens) => [lens, []]));
  for (const { slot, questions } of readJson(join(dir, "plan.json"))) {
    for (const { id, lens } of questions ?? []) {
      const answer = { id, slot, status: "answered", path: CITED, line: 1, fact: "the line says so" };
      byLens[lens.replace("review-pr-", "")].push(answer);
    }
  }
  return byLens;
}

export const answersFile = (dir, lens) => join(dir, `answers-${lens}.json`);

// A review directory after the four judges ran: the pr-909 inputs, the plan
// cut into batches, each lens's answers to its own questions, and each lens's
// fixture result as its judge file.
export function judgeDir(t) {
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
