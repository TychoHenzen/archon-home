import { existsSync } from "node:fs";
import { at, findings, inputs, readJson, writeJson } from "./review-io.mjs";

function scannerQuestion(question, file, findings) {
  const details = findings.map(({ id, line, rule, message }) => `${id} L${line} ${rule}: ${message}`);
  return {
    ...question,
    files: [file],
    scanner: findings.map(({ id }) => id),
    question: "At the reviewed head, does each finding appear, is the path excluded, " +
      "and does the rule apply? " + details.join("; "),
  };
}

function moveQuestion(entry, target, question, corrected) {
  if (target.questions.length >= 2 || target.questions.some((item) => item.scanner?.length)) return;
  target.questions.push(corrected);
  if (entry.questions.length > 1) {
    entry.questions.splice(entry.questions.indexOf(question), 1);
    return;
  }
  entry.questions = [{
    id: `${question.id}-output`,
    lens: question.lens,
    files: [entry.slot.slice("file:".length), ...corrected.files],
    question: "What changes in this file, and does it agree with the corresponding source change?",
    risk: "The changed files could disagree.",
  }];
}

// Scanner ids come from the diff. Only repair an unambiguous file assignment before judging.
export function alignScannerQuestions(plan, violations) {
  const byId = new Map(violations.map(({ id, file }) => [id, file]));
  const slots = new Map(plan.map((entry) => [entry.slot, entry]));
  for (const entry of plan) {
    if (!entry.slot.startsWith("file:")) continue;
    for (const question of [...(entry.questions ?? [])]) {
      if (!Array.isArray(question.scanner) || !question.scanner.length) continue;
      const files = new Set(question.scanner.map((id) => byId.get(id)));
      const [file] = files;
      if (files.size !== 1 || !file) continue;
      const target = slots.get(`file:${file}`);
      if (!target?.questions) continue;
      const findings = violations.filter((item) => item.file === file);
      const corrected = scannerQuestion(question, file, findings);
      if (target === entry) {
        if (findings.some(({ id }) => !question.scanner.includes(id))) Object.assign(question, corrected);
        continue;
      }
      moveQuestion(entry, target, question, corrected);
    }
  }
}

export function prepareScannerQuestions(dir) {
  const path = at(dir, "plan.json");
  const plan = readJson(path);
  const violations = at(dir, "violations.json");
  if (!existsSync(violations)) {
    const files = inputs(dir);
    findings(["violations", files.scan, files.diff, `--out=${violations}`]);
  }
  alignScannerQuestions(plan, readJson(violations));
  writeJson(path, plan);
}
