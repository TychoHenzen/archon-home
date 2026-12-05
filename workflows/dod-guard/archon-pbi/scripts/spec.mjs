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
// examples section and a hash of each example in it. The approval holds while
// every example the body has now is one the owner approved, word for word, so
// a build that drops an example (moves it to a `Keeps:` line) keeps it, and
// an added or changed example needs the owner again. A record written before
// the per-example hashes (2026-12-04) names the section alone and holds only
// while the section is unchanged. On 2026-12-01 to 2026-12-03 write-off #64,
// #66 and #67 each waited about twelve hours for a second approval after the
// build moved one example to `Keeps:`. Only pbi-ask's decide node writes the
// record, from the owner's choice. That is a rule, not a lock: a session
// with the same GitHub token could post one, so refine-spec is told never
// to. Such a root is built test first (tdd.mjs) where the repository has a
// test-first profile, and by the plain build elsewhere.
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
const PART = /^Example (intro|E\d+): ([0-9a-f]{64})$/gmu;
const EXAMPLE = /^### (E\d+):[ \t]*(.*?)[ \t]*$/gmu;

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
export function buildOf({ body, structured, profiled, comments = [] }) {
  const kind = specKind(body);
  if (structured || kind === null) {
    return "plan";
  }
  return kind !== CHORE && profiled && !renderHeld(comments) ? "tdd" : "plain";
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

// The `## Examples` section cut at each `### E<n>: <name>` heading: the
// text before the first example (the section's heading, and any intro under
// it), then each example with its id, name and text.
function examplesSplit(body) {
  const section = examplesOf(body);
  const heads = [...section.matchAll(EXAMPLE)];
  return {
    intro: section.slice(0, heads[0]?.index ?? section.length).trim(),
    examples: heads.map((head, index) => ({
      id: head[1],
      name: head[2],
      text: section.slice(head.index, heads[index + 1]?.index ?? section.length).trim(),
    })),
  };
}

// The spec's examples, each with the text under its `### E<n>: <name>` heading.
export function examplesFrom(body) {
  const { examples } = examplesSplit(body);
  const ids = new Set(examples.map(({ id }) => id));
  if (ids.size !== examples.length) {
    throw new Error("the spec names an example twice");
  }
  return examples;
}

const sha = (text) => createHash("sha256").update(text).digest("hex");

export const examplesHash = (body) => sha(examplesOf(body));

// One `<label>:<hash>` entry per part of the section an approval covers:
// "intro" for the text before the first example, then each example by id.
function partsOf(body) {
  const { intro, examples } = examplesSplit(body);
  return [`intro:${sha(intro)}`, ...examples.map(({ id, text }) => `${id}:${sha(text)}`)];
}

// `hash` is that of the examples the owner was shown. `body` is the issue's
// body as the decide node reads it. While its examples are still the ones
// shown, the record names each part too, so approved() keeps the approval
// when a later build drops an example. An edit made while the question
// waited leaves the record naming the old section alone, which matches
// nothing, so the root waits for approval again.
export function approvalRecord(hash, body = null) {
  if (!/^[0-9a-f]{64}$/u.test(String(hash))) {
    throw new Error(`an approval names the hash of the examples shown, not ${hash}`);
  }
  const lines = [recordPrefix(APPROVAL), "", `Examples: ${hash}`];
  if (body !== null && examplesHash(body) === hash) {
    lines.push(...partsOf(body).map((part) => `Example ${part.replace(":", ": ")}`));
  }
  return lines.join("\n");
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

export function approvalQuestion(number) {
  return `${APPROVAL_QUESTION}${number}: do the examples below describe what you want built? Approve them, or choose revise and say what to change.`;
}

export const isApprovalQuestion = (text) => String(text ?? "").startsWith(APPROVAL_QUESTION);

// The parts a record approved, as partsOf writes them.
const approvedParts = (record) =>
  new Set([...String(record ?? "").replace(/\r\n/gu, "\n").matchAll(PART)].map(([, label, hash]) => `${label}:${hash}`));

// Whether one trusted approval record covers the examples the body holds now:
// it names the section as it is, or it names every part of it, the intro and
// each example, word for word. A section with no example left is never
// covered by parts, so an emptied section waits for the owner.
export function approved(issue) {
  const hash = examplesHash(issue.body);
  const parts = partsOf(issue.body);
  return trustedRecords(issue.comments, APPROVAL).some(({ body }) => {
    if (recordField(body, HASH) === hash) {
      return true;
    }
    const named = approvedParts(body);
    return parts.length > 1 && parts.every((part) => named.has(part));
  });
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
