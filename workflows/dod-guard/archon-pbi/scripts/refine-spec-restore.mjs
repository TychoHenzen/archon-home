// A missing Request is repairable only if the proposal retained the prepared
// acceptance criteria. Leave the original proposal as evidence and validate
// the repaired copy through the unchanged strict publisher.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { criteriaOf, sectionOf } from "./spec-body.mjs";
import { validateSpec } from "./refine-spec-validation.mjs";

const REQUEST = "## Request";
const normalized = (text) => String(text ?? "").replaceAll("\r\n", "\n");

function originalRequest(original) {
  const request = sectionOf(original, REQUEST);
  const lines = request.split("\n").slice(1).filter((line) => line.trim());
  if (lines.length > 0 && lines.every((line) => line.startsWith(">"))) return request;
  return `${REQUEST}\n\n${original.split("\n").map((line) => `> ${line}`).join("\n")}`;
}

function requireCriteria(original, candidate) {
  const retained = new Set(criteriaOf(candidate));
  const missing = criteriaOf(original).filter((criterion) => !retained.has(criterion));
  if (missing.length) {
    throw new Error(`refined body needs ## Request and lost prepared acceptance criteria: ${missing.join("; ")}`);
  }
}

function restored(original, candidate) {
  if (!original.trim()) throw new Error("refined body needs ## Request; prepared body is absent");
  requireCriteria(original, candidate);
  const goal = candidate.search(/^## Goal$/mu);
  if (goal < 0) throw new Error("refined body needs ## Goal before Request can be restored");
  return validateSpec(`${candidate.slice(0, goal)}${originalRequest(original)}\n\n${candidate.slice(goal)}`);
}

function liveBody({ repository, issue, artifacts, runGh }) {
  const args = ["issue", "view", issue, "--repo", repository, "--json", "body"];
  return normalized(JSON.parse(runGh(args, artifacts)).body);
}

export function requestRestoredFile(context) {
  const candidate = normalized(readFileSync(context.file, "utf8"));
  if (sectionOf(candidate, REQUEST)) return context.file;
  const original = normalized(context.original);
  const body = restored(original, candidate);
  const live = liveBody(context);
  if (live !== original && live !== body) throw new Error("issue body changed since refinement was prepared");
  const file = join(context.artifacts, "refined-spec.restored-request.md");
  writeFileSync(file, body, "utf8");
  return file;
}
