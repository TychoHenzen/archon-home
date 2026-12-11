// The options step: validate the session's findings.json against the pulled
// traces and the checkout, record what is offered and what is not, and build
// the form the maintainer answers.
import { join } from "node:path";
import { forbidden, git, NONE, readJson, writeJson } from "./common.mjs";

const ID = /^[a-z0-9][a-z0-9-]*$/;
// Any case, so "Run 2 steps 9-9" is checked too; "rerun 1" is no cite.
const CITE = /\brun (\d+) steps? (\d+)(?:\s*-\s*(\d+))?/gi;
export const CAUSES = new Set([
  "missing step",
  "ambiguous wording",
  "ignored instruction",
  "escape hatch",
  "broken script",
  "wrong altitude",
  "lost late",
]);

// Every "run <k> steps <a>-<b>" in the text names a pulled run and steps it
// has. The problem names its subject: a finding's evidence, or a row.
export function citeProblem(evidence, traces, subject = "evidence") {
  const cites = [...String(evidence ?? "").matchAll(CITE)];
  if (cites.length === 0) {
    return `${subject} cites no "run <k> steps <a>-<b>"`;
  }
  for (const [, k, from, to] of cites) {
    const trace = traces.find((entry) => entry.k === Number(k));
    const last = Number(to ?? from);
    if (!trace) {
      return `${subject} cites run ${k}, which was not pulled`;
    }
    if (Number(from) < 1 || last > trace.steps || last < Number(from)) {
      return `${subject} cites steps ${from}-${last} of run ${k}, which has ${trace.steps}`;
    }
  }
  return null;
}

function findingProblem(finding, seen, traces, tracked) {
  if (!ID.test(String(finding.id)) || finding.id === NONE || seen.has(finding.id)) {
    return `bad or repeated id ${JSON.stringify(finding.id)}`;
  }
  if (!CAUSES.has(finding.cause)) {
    return `cause ${JSON.stringify(finding.cause)} is not a row of the Causes table`;
  }
  const file = String(finding.file ?? "");
  if (forbidden(file) || !tracked.has(file) || !file.endsWith(".md")) {
    return `file ${JSON.stringify(file)} is not a tracked Markdown file of this checkout`;
  }
  if (String(finding.fix ?? "").trim() === "") {
    return "names no fix";
  }
  return citeProblem(finding.evidence, traces);
}

function entryOf(finding) {
  return {
    id: String(finding.id),
    title: String(finding.title ?? finding.id),
    cause: String(finding.cause ?? ""),
    file: String(finding.file ?? ""),
    fix: String(finding.fix ?? ""),
    expect: String(finding.expect ?? "").trim(),
  };
}

function formMessage(dir, findings, rejected) {
  const intro =
    "Pick the findings to apply; each becomes one edit and one commit. " +
    `The full report, with evidence, is in ${join(dir, "report.md")}.`;
  const blocks = findings.map(
    (finding) => `${finding.id}: ${finding.title} (${finding.cause})\n  file: ${finding.file}\n  fix: ${finding.fix}`,
  );
  const rejectedLines = rejected.map((entry) => `${entry.id}: not offered, ${entry.problem}`);
  return [intro, ...blocks, ...rejectedLines].join("\n\n");
}

export function options({ dir, repo }) {
  const { traces } = readJson(join(dir, "traces.json"));
  const raw = readJson(join(dir, "findings.json"));
  const tracked = new Set(git(repo, ["ls-files", "-z"]).split("\0").filter(Boolean));
  const seen = new Set();
  const findings = [];
  const rejected = [];
  for (const finding of Array.isArray(raw.findings) ? raw.findings : []) {
    const problem = findingProblem(finding, seen, traces, tracked);
    seen.add(finding.id);
    const entry = entryOf(finding);
    if (problem) {
      rejected.push({ ...entry, problem });
    } else {
      findings.push(entry);
    }
  }
  writeJson(join(dir, "items.json"), { findings, rejected });
  const choices = findings.map((finding) => ({
    id: finding.id,
    label: finding.title,
    does: `${finding.cause}: edit ${finding.file}`,
  }));
  choices.push({ id: NONE, label: "Accept nothing", does: "end the run with no edit" });
  return {
    options: choices,
    count: String(findings.length),
    message: formMessage(dir, findings, rejected),
  };
}
