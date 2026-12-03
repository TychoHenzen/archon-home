// The spec path (a queue's `flow` input set to "spec"; owner, 2026-12-01).
// Refinement settles design decisions only: it writes what a player or user
// can observe, each line with the source it comes from and why it matters,
// and leaves files, code and tasks to implementation. A spec body therefore
// has none of the records dod-guard's step plans keep under
// `## Implementation notes`, and the classifier reads it as needing
// refinement. This module says when such a body is ready for build anyway,
// and which build takes it.
//
// A feature, a design change or a bug waits for the owner's approval of its
// examples. The approval is a record on the issue that names a hash of the
// examples, so an edit to them after the approval voids it. Only pbi-ask's
// decide node writes it, from the owner's choice. That is a rule, not a
// lock: a session with the same GitHub token could post one, so refine-spec
// is told never to. Such a root is built test first (tdd.mjs) where the
// repository has a test-first profile, and by the plain build elsewhere.
//
// A chore changes nothing a player or user observes, so it has no examples
// and needs no approval, and it never takes the test-first build: the
// test-first build finishes an example only once a new test has failed on it
// and then passed, and no test of a chore can fail first. Write-off #30's
// build spent 37 turns on a chore's frame-time example and left the frame
// slower. A chore takes its own path (owner, 2026-12-03): refine-spec writes
// its acceptance criteria, the approval step moves it straight to Todo, and
// the plain build delivers it.
//
// A root that already carries dod-guard's structured records or comments
// (step plans, a handoff) stays on the plan path to the end, whatever the
// queue's flow: submit-draft-pr and complete-pr read those comments too and
// treat the ticket as structured.
import { createHash } from "node:crypto";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");
const { parseIssueBodyRecords } = await importDodGuard("lib", "issue-body-records.mjs");
const { recordField, recordPrefix, trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

export const FLOWS = new Set(["plan", "spec"]);
export const BUILDS = new Set(["plan", "tdd", "plain"]);
export const KINDS = new Set(["feature", "design", "bug", "chore"]);
const SPEC = /<!-- archon:spec kind=([a-z]+) -->/u;
const APPROVAL = Object.freeze({ heading: "## Spec approved", marker: "<!-- pbi-spec-approved -->" });
const HASH = /^Examples: ([0-9a-f]{64})$/mu;

// The question pbi-ask turns into an approve-or-revise choice. reask.mjs
// asks a lost question again from the park's own text, so the kind of
// question has to be readable from the text alone.
export const APPROVAL_QUESTION = "Spec approval for #";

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

// Whether the body is a spec whose examples wait for the owner's approval:
// any marked kind but a chore. ASSUMPTION: a marker with a kind outside KINDS
// counts as a spec and still waits for approval, so a misspelled kind costs
// the owner one question, never an unchecked build.
export function testFirst(body) {
  const kind = specKind(body);
  return kind !== null && kind !== CHORE;
}

// The build a root takes. `structured` is whether dod-guard's
// structuredMarkers finds step-plan records or comments on the issue, and
// `profiled` whether the repository has a test-first profile (tdd.mjs). A
// body with no spec marker and no records has not been refined yet; it is
// given "plan", which no build stage reaches before refinement.
export function buildOf({ body, structured, profiled }) {
  const kind = specKind(body);
  if (structured || kind === null) {
    return "plan";
  }
  return kind !== CHORE && profiled ? "tdd" : "plain";
}

// The flow one root's refinement takes in a queue whose own flow is `flow`.
// A structured root keeps refine-backlog-item, which can correct the step
// plans it is built from; a spec root, chore or not, refines with refine-spec.
export function rootFlow(flow, structured) {
  return structured ? "plan" : flowOf(flow);
}

// The `## Examples` section, from its heading to the next `## ` heading.
export function examplesOf(body) {
  const text = String(body ?? "").replace(/\r\n/gu, "\n");
  const start = text.search(/^## Examples[ \t]*$/mu);
  if (start < 0) {
    return "";
  }
  const rest = text.slice(start);
  const next = rest.slice(1).search(/^## /mu);
  return (next < 0 ? rest : rest.slice(0, next + 1)).trim();
}

// The text of every checkbox under `## Acceptance criteria`, checked or not.
// A build delivers these, and dod-guard's ordinary path proves each one in
// the draft pull request's body, so they are read with complete-pr's parser.
export const criteriaOf = (body) => acceptanceCriteria(body).map(({ text }) => text);

export function examplesHash(body) {
  return createHash("sha256").update(examplesOf(body)).digest("hex");
}

// `hash` is that of the examples the owner was shown, so an edit made while
// the question waited leaves the approval naming the old text, and the root
// waits for approval again.
export function approvalRecord(hash) {
  if (!/^[0-9a-f]{64}$/u.test(String(hash))) {
    throw new Error(`an approval names the hash of the examples shown, not ${hash}`);
  }
  return [recordPrefix(APPROVAL), "", `Examples: ${hash}`].join("\n");
}

export function approvalQuestion(number) {
  return `${APPROVAL_QUESTION}${number}: do the examples below describe what you want built? Approve them, or choose revise and say what to change.`;
}

export const isApprovalQuestion = (text) => String(text ?? "").startsWith(APPROVAL_QUESTION);

// Whether a trusted approval record names the examples the body holds now.
export function approved(issue) {
  const hash = examplesHash(issue.body);
  return trustedRecords(issue.comments, APPROVAL).some(({ body }) => recordField(body, HASH) === hash);
}

// The errors dod-guard's record parser gives a body with no records at all:
// exactly what a spec body lacks by design. Read from the parser itself, so
// a reworded error in dod-guard cannot keep every spec root out of build.
function missingRecords(number) {
  return new Set(parseIssueBodyRecords("").errors.map((error) => `issue #${number} ${error}`));
}

// A classifier group for an unstructured spec root, read again: the missing
// records are no fault, every other reason stands (a refine request, an
// unreadable supersedes record). A feature, a design change or a bug waits
// for the owner's approval; a chore does not. A root left with no reason is
// ready for build, since the classifier decides refinement last, after the
// branch and the blockers.
export function specGroup(group, issue, structured = false) {
  if (group.kind !== "needs-refinement" || structured || specKind(issue?.body) === null) {
    return group;
  }
  const missing = missingRecords(group.rootIssueNumber);
  const reasons = group.reasons.filter((reason) => !missing.has(reason));
  if (criteriaOf(issue?.body).length === 0) {
    reasons.push(`issue #${group.rootIssueNumber} has no checkbox under ## Acceptance criteria for a build to deliver`);
  }
  if (testFirst(issue?.body) && !approved(issue)) {
    reasons.push(`issue #${group.rootIssueNumber} waits for the owner's approval of its examples`);
  }
  if (reasons.length > 0) {
    return { ...group, reasons };
  }
  return { ...group, kind: "eligible", status: group.projectStatus, reasons: [] };
}
