// What the deciding session may decide about a discovery, and the checks that
// need no GitHub read: each queued record is decided once, each outcome has
// what it writes, and the issue a filed discovery becomes.
import { refMarker } from "../../archon-pbi/scripts/discoveries.mjs";
import { pbiIssue } from "../../archon-shared/scripts/backlog.mjs";

const KEY = /^[a-z0-9][a-z0-9-]{2,80}$/u;
const OUTCOMES = ["file", "track", "drop"];
const TITLE_LIMIT = 200;
// What a kept record is (policy.md): `player` when a player or user of the
// repository's product would notice it, `housekeeping` when nobody would:
// CI, docs, tests, smoke checks, tooling and consistency.
const KINDS = ["player", "housekeeping"];
// The label on a repository's combined housekeeping issue. On 2026-12-01 to
// 2026-12-04 discovery filed every small finding on write-off as an issue of
// its own, and more than 25 closed with no change a player would see. The
// owner ruled that one run files at most one housekeeping issue, and that
// while it is open later runs add their records to it.
export const HOUSEKEEPING = "pbi-housekeeping";
// Where a defect in the workflow itself is filed instead of the product's
// board (owner, 2026-12-04): dod-guard's in its own repository, and the
// Archon pack's in archon-home.
export const TOOL_REPOSITORIES = Object.freeze(["TychoHenzen/dod-guard", "TychoHenzen/archon-home"]);

// The repositories a decision may write to, spelled as given here: the
// product's and the two tools'. GitHub reads a name in any case.
const targetsOf = (queue) => [queue.repository, ...TOOL_REPOSITORIES];
export const targetOf = (queue, name) =>
  targetsOf(queue).find((target) => target.toLowerCase() === String(name ?? "").trim().toLowerCase()) ?? "";

export const text = (value) => (typeof value === "string" ? value.trim() : "");

function shapeProblems(decision, at) {
  const problems = [];
  const name = typeof decision?.key === "string" ? decision.key : `decision ${at + 1}`;
  // A missing, null or numeric key fails here, rather than passing as the text "undefined", "null" or its digits.
  if (!(typeof decision?.key === "string" && KEY.test(decision.key))) {
    problems.push(`${name}: key must be 3 to 81 lowercase letters, digits and hyphens`);
  }
  if (!OUTCOMES.includes(decision?.outcome)) {
    problems.push(`${name}: outcome must be one of ${OUTCOMES.join(", ")}`);
  }
  if (text(decision?.reason) === "") {
    problems.push(`${name}: reason is empty`);
  }
  if (!Array.isArray(decision?.refs) || decision.refs.length === 0) {
    problems.push(`${name}: refs is empty`);
  }
  return problems;
}

// A kept record names what it is and where it goes. Whether a defect is the
// workflow's own is the deciding session's call (policy.md), so the script
// checks only that the repository is one of the three.
function keptProblems(decision, queue) {
  const { key } = decision;
  const problems = [];
  if (!KINDS.includes(decision.kind)) {
    problems.push(`${key}: kind must be one of ${KINDS.join(", ")}`);
  }
  if (targetOf(queue, decision.repository) === "") {
    problems.push(`${key}: repository must be one of ${targetsOf(queue).join(", ")}, not "${text(decision.repository)}"`);
  }
  return problems;
}

function outcomeProblems(decision, queue, issueText) {
  const { key, outcome } = decision;
  if (outcome !== "drop") {
    const kept = keptProblems(decision, queue);
    if (kept.length > 0) {
      return kept;
    }
  }
  if (outcome === "file") {
    const title = text(decision.title);
    if (title === "" || title.includes("\n") || title.length > TITLE_LIMIT) {
      return [`${key}: a filed discovery needs a one-line title under ${TITLE_LIMIT} characters`];
    }
    if (text(decision.idea) === "" || text(decision.context) === "") {
      return [`${key}: a filed discovery needs its idea and context`];
    }
    if (!Array.isArray(decision.questions) || decision.questions.some((question) => text(question) === "")) {
      return [`${key}: questions must be a list of non-empty lines`];
    }
    const { problem } = issueText(decision);
    return problem ? [`${key}: ${problem}`] : [];
  }
  if (outcome === "track" && !(Number.isInteger(decision.issue) && decision.issue > 0)) {
    return [`${key}: a tracked discovery needs the open issue's number`];
  }
  return [];
}

// One run files at most one housekeeping issue in each repository, with every
// housekeeping record it keeps there. ASSUMPTION: the owner's "one per run"
// counts per repository, because an issue cannot span two, and a tool's
// housekeeping never goes on the product's board.
function housekeepingFilings(queue, decisions) {
  const byTarget = new Map();
  for (const decision of decisions) {
    if (decision?.outcome === "file" && decision.kind === "housekeeping" && targetOf(queue, decision.repository)) {
      const target = targetOf(queue, decision.repository);
      byTarget.set(target, [...(byTarget.get(target) ?? []), decision.key]);
    }
  }
  return [...byTarget]
    .filter(([, keys]) => keys.length > 1)
    .map(([target, keys]) => `${keys.join(", ")} each file a housekeeping issue in ${target}; file one there that names every item`);
}

// Every check that needs no GitHub read: each queued ref is decided exactly
// once, keys are valid and unique, each outcome has what it writes, and a run
// files at most one housekeeping issue in a repository.
export function checkDecisions(queue, decisions, issueText) {
  if (!Array.isArray(decisions)) {
    return ["decisions.json has no decisions list"];
  }
  const queued = new Set(queue.records.map(({ ref }) => ref));
  const seenKeys = new Set();
  const decided = new Map();
  const problems = [];
  decisions.forEach((decision, at) => {
    const shape = shapeProblems(decision, at);
    problems.push(...shape);
    if (seenKeys.has(decision?.key)) {
      problems.push(`${decision.key}: the key is used twice`);
    }
    seenKeys.add(decision?.key);
    for (const ref of Array.isArray(decision?.refs) ? decision.refs : []) {
      if (!queued.has(ref)) {
        problems.push(`${decision.key}: ${ref} is not in the queue`);
      } else if (decided.has(ref)) {
        problems.push(`${ref} is decided by both ${decided.get(ref)} and ${decision.key}`);
      }
      decided.set(ref, decision?.key);
    }
    if (shape.length === 0) {
      problems.push(...outcomeProblems(decision, queue, issueText));
    }
  });
  const missing = [...queued].filter((ref) => !decided.has(ref));
  if (missing.length > 0) {
    problems.push(`no decision covers ${missing.join(", ")}`);
  }
  problems.push(...housekeepingFilings(queue, decisions));
  return problems;
}

// Where the records came from: each root and the run that found it there. In
// an issue filed in another repository a bare #12 would name that
// repository's issue, so the root is named with its own repository there.
export function sourcesOf(refs, queue, target) {
  const byRef = new Map(queue.records.map((record) => [record.ref, record]));
  const home = target && target !== queue.repository ? queue.repository : "";
  const seen = new Set();
  const parts = [];
  for (const ref of refs) {
    const record = byRef.get(ref);
    const label = `${home}#${record.issue} (${record.queue ? `pbi-${record.queue}-queue ` : ""}run ${record.run})`;
    if (!seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  return parts.join(", ");
}

// A filed discovery's issue, in add-backlog-idea's layout so the refine queue
// takes it from Backlog. The markers let a pass that stopped after the create
// find the issue again instead of filing it twice, and the build queue reads
// them to take the issue after the owner's own (route.mjs). A combined
// housekeeping issue says that later runs add to it.
export function issueTextOf(queue) {
  return (decision) => {
    const target = targetOf(queue, decision.repository) || queue.repository;
    const questions = (decision.questions ?? []).map((question) => `- ${text(question)}`);
    const at = target === queue.repository ? queue.base.branch : `${queue.repository}'s ${queue.base.branch}`;
    const found = `Found by ${sourcesOf(decision.refs, queue, target)}, and checked against ${at} at ${queue.base.sha} by pbi-discovery-queue.`;
    const combined =
      decision.kind === "housekeeping"
        ? [
            "",
            "This is the combined housekeeping issue: nothing in it changes what a player or user sees. " +
              "While it is open, pbi-discovery-queue adds each new housekeeping record to it as a comment instead of filing another issue.",
          ]
        : [];
    const lines = [
      `# ${text(decision.title)}`,
      ...decision.refs.map(refMarker),
      "## Idea",
      "",
      text(decision.idea),
      "",
      "## Context",
      "",
      text(decision.context),
      "",
      found,
      ...combined,
      ...(questions.length > 0 ? ["", "## Open questions", "", ...questions] : []),
    ];
    return pbiIssue(lines.join("\n"));
  };
}
