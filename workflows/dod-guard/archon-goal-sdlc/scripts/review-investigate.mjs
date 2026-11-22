// review-pr "Investigate" and "Verify" as goal-sdlc nodes: dispatch one
// batch at a time up the model ladder, merge and check the answers, and send a
// rejected batch back with the verifier's gap.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import {
  at,
  attemptsOf,
  findings,
  git,
  headOf,
  inputs,
  readJson,
  readStage,
  rootOf,
  stage,
  stageFile,
  step,
  writeJson,
} from "./review-io.mjs";
import { nextBatch, oneLine, rejectBatches, STAGES, sendBatch } from "./review-steps.mjs";

function pendingBatches(dir) {
  const answersDir = at(dir, "answers");
  mkdirSync(answersDir, { recursive: true });
  return findings([
    "pending",
    inputs(dir).plan,
    `--head=${headOf(dir)}`,
    `--answers-dir=${answersDir}`,
    `--root=${rootOf(dir)}`,
  ]).pending;
}

export function batchNext({ dir }) {
  return step(dir, "investigate", () => {
    const next = nextBatch(pendingBatches(dir), attemptsOf(dir));
    if (next.state !== "run") {
      return JSON.stringify({
        model: "",
        agent: "",
        failures: "",
        batch: "",
        batch_file: "",
        answers_file: "",
        ...next,
      });
    }
    writeJson(at(dir, "attempts.json"), sendBatch(attemptsOf(dir), next.batch));
    return JSON.stringify({
      ...next,
      batch_file: at(at(dir, "batches"), `${next.batch}.json`),
      answers_file: at(at(dir, "answers"), `${next.batch}.json`),
    });
  });
}

// The inner loop's until_bash: exit 0 once no batch is left to dispatch.
export function batchLeft({ dir }) {
  const left = JSON.parse(batchNextPeek(dir));
  return { out: "", code: left.state === "run" ? 1 : 0 };
}

function batchNextPeek(dir) {
  if (STAGES.slice(0, 2).some((name) => readStage(dir, name)?.state !== "ready")) {
    return JSON.stringify({ state: "halt" });
  }
  try {
    return JSON.stringify(nextBatch(pendingBatches(dir), attemptsOf(dir)));
  } catch {
    return JSON.stringify({ state: "halt" });
  }
}

// review-pr "Verify": merge the answers files, then require a clean checkout
// and an answers directory holding only batch answers files.
export function answers({ dir, repo }) {
  return step(dir, "investigate", () => {
    const next = nextBatch(pendingBatches(dir), attemptsOf(dir));
    if (next.state === "blocked") {
      throw new Error(next.blocked);
    }
    const answersDir = at(dir, "answers");
    const merged = findings([
      "answers",
      inputs(dir).plan,
      `--head=${headOf(dir)}`,
      `--answers-dir=${answersDir}`,
      `--root=${rootOf(dir)}`,
      `--out=${at(dir, "answers.json")}`,
    ]);
    const dirty = git(repo, ["status", "--porcelain"]);
    if (dirty !== "") {
      throw new Error(`an investigator wrote in the checkout: ${oneLine(dirty)}`);
    }
    const batchNames = new Set(readdirSync(at(dir, "batches")));
    const stray = readdirSync(answersDir).filter((name) => !batchNames.has(name));
    if (stray.length > 0) {
      throw new Error(`an investigator wrote outside its answers file: ${stray.join(", ")}`);
    }
    return stage(dir, "investigate", { state: "ready", ...merged });
  });
}

// A rejected batch's answers file moves aside, so `pending` lists the batch
// again and the next dispatch carries the verifier's gap.
export function reject({ dir, failed }) {
  return step(dir, "verify", () => {
    const list = JSON.parse(failed);
    const rejectedDir = at(dir, "rejected");
    mkdirSync(rejectedDir, { recursive: true });
    const attempts = rejectBatches(attemptsOf(dir), list);
    for (const { batch } of list) {
      const file = at(at(dir, "answers"), `${batch}.json`);
      if (existsSync(file)) {
        renameSync(file, at(rejectedDir, `${batch}-${attempts[batch].rejected}.json`));
      }
    }
    writeJson(at(dir, "attempts.json"), attempts);
    if (list.length > 0) {
      rmSync(stageFile(dir, "investigate"), { force: true });
      return stage(dir, "verify", { state: "redo", rejected: list.map(({ batch }) => batch) });
    }
    return stage(dir, "verify", { state: "ready" });
  });
}

// The outer verify loop's until_bash: exit 0 once the answers are verified or
// the review stopped.
export function verified({ dir }) {
  const investigate = readStage(dir, "investigate")?.state;
  const verify = readStage(dir, "verify")?.state;
  const stopped = STAGES.slice(0, 2).some((name) => readStage(dir, name)?.state !== "ready");
  return { out: "", code: stopped || investigate === "blocked" || verify === "ready" ? 0 : 1 };
}

export function batchOfQuestions(dir) {
  const map = new Map();
  for (const name of readdirSync(at(dir, "batches"))) {
    const doc = readJson(at(at(dir, "batches"), name));
    for (const question of doc.questions) {
      map.set(question.id, doc.batch);
    }
  }
  return map;
}
