// The spec path (a queue's `flow` input set to "spec"; owner, 2026-12-01).
// Refinement settles design decisions only: it writes what a player or user
// can observe, each line with the source it comes from and why it matters,
// and leaves files, code and tasks to implementation. A spec body therefore
// has none of the records dod-guard's step plans keep under
// `## Implementation notes`, and the classifier reads it as needing
// refinement. This module says when such a body is ready for build anyway,
// and which build takes it.
//
// The owner's part is answering questions, not approving text (owner,
// 2026-12-05: "i will not read a wall of text"). Until then each feature
// waited for the owner to approve its whole `## Examples` section, often
// 5,000 characters, while the choices that shaped it sat under
// `## Design decisions`, made by the session itself. Now refine-spec asks
// the owner each design choice that changes what a player or user sees and
// that no source settles, as a question with an explanation and two or
// three options, under `## Questions for the owner`. pbi-ask puts each one
// to the owner as a one-tap choice, and the next refine-spec pass writes the answers in. A
// spec with no open question goes to Todo with nobody asked. A feature, a
// design change or a bug is built test first (tdd.mjs) where the repository
// has a test-first profile, and by the plain build elsewhere.
//
// A chore changes nothing a player or user observes, so it has no examples
// and rarely a question for the owner, and it never takes the test-first build: the
// test-first build finishes an example only once a new test has failed on it
// and then passed, and no test of a chore can fail first. Write-off #30's
// build spent 37 turns on a chore's frame-time example and left the frame
// slower. A chore takes its own path (owner, 2026-12-03): refine-spec writes
// its acceptance criteria, and the plain build delivers it.
//
// A root that already carries dod-guard's structured records or comments
// (step plans, a handoff) stays on the plan path to the end, whatever the
// queue's flow: submit-draft-pr and complete-pr read those comments too and
// treat the ticket as structured.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { criteriaOf } from "./spec-body.mjs";
import { QUESTIONS_HEADING, questionsOf } from "./spec-questions.mjs";
export { examplesOf, criteriaOf, examplesFrom } from "./spec-body.mjs";
export {
  SPEC_QUESTIONS,
  QUESTIONS_HEADING,
  LIMITS,
  questionsOf,
  questionsFrom,
  specQuestion,
  isSpecQuestion,
} from "./spec-questions.mjs";

const { parseIssueBodyRecords } = await importDodGuard("lib", "issue-body-records.mjs");

export const FLOWS = new Set(["plan", "spec"]);
export const BUILDS = new Set(["plan", "tdd", "plain"]);
export const KINDS = new Set(["feature", "design", "bug", "chore"]);
const SPEC = /<!-- archon:spec kind=([a-z]+) -->/u;

// An empty value is an unset input, so it takes the input's default.
export function flowOf(value) {
  const flow = String(value ?? "").trim() || "plan";
  if (!FLOWS.has(flow)) {
    throw new Error(`flow must be plan or spec, not ${flow}`);
  }
  return flow;
}

// The kind the spec's marker states, or null for a body that is no spec.
export function specKind(body) {
  return SPEC.exec(String(body ?? ""))?.[1] ?? null;
}

export const CHORE = "chore";

// The build a root takes. `structured` is whether dod-guard's
// structuredMarkers finds step-plan records or comments on the issue, and
// `profiled` whether the repository has a test-first profile (tdd.mjs). A
// body with no spec marker and no records has not been refined yet; it is
// given "plan", which no build stage reaches before refinement.
export function buildOf({ body, structured, profiled, comments = [] }) {
  const kind = specKind(body);
  if (structured || kind === null) {
    return "plan";
  }
  return testFirst(kind, profiled, comments) ? "tdd" : "plain";
}

const testFirst = (kind, profiled, comments) => kind !== CHORE && profiled && !renderHeld(comments);

// The flow one root's refinement takes in a queue whose own flow is `flow`.
// A structured root keeps refine-backlog-item, which can correct the step
// plans it is built from; a spec root, chore or not, refines with refine-spec.
export function rootFlow(flow, structured) {
  return structured ? "plan" : flowOf(flow);
}

// The render gate's verdict comment (render.mjs commentOf) starts with one of
// these markers.
export const RENDER_PASSED = "<!-- pbi-render passed -->";
export const RENDER_HELD = "<!-- pbi-render held -->";

// Whether the newest render verdict on the issue held its build back. Such a
// root's next build is the plain build (buildOf): every example of its
// test-first build is already closed, so a test-first build would do nothing,
// while the plain build's one session follows the direction it is given and
// may change any file.
export function renderHeld(comments) {
  const verdicts = (comments ?? [])
    .map(({ body }) => String(body ?? "").trimStart())
    .filter((body) => body.startsWith(RENDER_PASSED) || body.startsWith(RENDER_HELD));
  return verdicts.length > 0 && verdicts.at(-1).startsWith(RENDER_HELD);
}

// The errors dod-guard's record parser gives a body with no records at all:
// exactly what a spec body lacks by design. Read from the parser itself, so
// a reworded error in dod-guard cannot keep every spec root out of build.
function missingRecords(number) {
  return new Set(parseIssueBodyRecords("").errors.map((error) => `issue #${number} ${error}`));
}

// What the spec's body itself holds back from the build queue: no criteria to
// deliver, or questions for the owner.
function bodyReasons(number, body) {
  const reasons = [];
  if (criteriaOf(body).length === 0) {
    reasons.push(`issue #${number} has no checkbox under ## Acceptance criteria for a build to deliver`);
  }
  if (questionsOf(body) !== "") {
    reasons.push(`issue #${number} waits for the owner's answers to its questions under ${QUESTIONS_HEADING}`);
  }
  return reasons;
}

const unrefinedSpec = ({ kind }, issue, structured) =>
  kind === "needs-refinement" && !structured && specKind(issue?.body) !== null;

// A classifier group for an unstructured spec root, read again: the missing
// records are no fault, every other reason stands (a refine request, an
// unreadable supersedes record). A spec with questions open waits for the
// owner's answers and the refine-spec pass that writes them in. A root left
// with no reason is ready for build, since the classifier decides refinement
// last, after the branch and the blockers.
export function specGroup(group, issue, structured = false) {
  if (!unrefinedSpec(group, issue, structured)) {
    return group;
  }
  const number = group.rootIssueNumber;
  const missing = missingRecords(number);
  const reasons = [...group.reasons.filter((reason) => !missing.has(reason)), ...bodyReasons(number, issue?.body)];
  if (reasons.length > 0) {
    return { ...group, reasons };
  }
  return { ...group, kind: "eligible", status: group.projectStatus, reasons: [] };
}
