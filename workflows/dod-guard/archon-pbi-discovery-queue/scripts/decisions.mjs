// What the deciding session may decide about a discovery, and the checks that
// need no GitHub read: each queued record is decided once, each outcome has
// what it writes, and a filed discovery fits the issue it becomes (the issue's
// layout is issue-text.mjs).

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
// The longest body a combined housekeeping issue is filed with: #134 was filed
// at 10773 characters, too long for refinement to quote, and was split into #139
// to #143. ASSUMPTION: the quote and a spec of up to 3200 characters (#140 to
// #143) share the refined body's 8000-character cap, so 4000 leaves room.
export const COMBINED_BODY_LIMIT = 4000;
// The longest body a player issue is filed with, for the same reason: refinement
// quotes the issue whole inside its 8000 characters. A longer write-up is not
// filed, and its records wait for the next run to write it again (#190). The
// longest player issue filed before this was #191, at 3954 characters.
export const PLAYER_BODY_LIMIT = 4000;
// The longest each part of a player write-up may be, which the deciding session's
// form states (decide.md). ASSUMPTION: a title of the 200 characters it may take,
// the markers, the headings and the found-by line take about 500 more, so a
// write-up within these fits PLAYER_BODY_LIMIT (decisions.test.mjs checks it).
export const PLAYER_PART_LIMITS = Object.freeze({ idea: 300, context: 2800, questions: 400 });
// The longest one item of that issue, so that several fit one body and no
// item is ever cut to fit. ASSUMPTION: a record's own text (title, places,
// evidence and effect) runs to about 1000 characters at most, and the session
// states each item in about half of that.
export const ITEM_LIMIT = 600;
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
// One line of a list: a comment or an item as one bullet, with the bullet the
// session may have written itself taken off.
export const oneLine = (value) => text(value).replace(/\s+/gu, " ").replace(/^- /u, "");

// The items of a combined housekeeping filing. Each one names the records it
// covers, so the script can leave out an item that does not fit the body and
// leave its records undecided, for a later run to add as comments.
export function itemsOf(decision) {
  const given = Array.isArray(decision.items) ? decision.items : [];
  return given.map((item) => ({ refs: Array.isArray(item?.refs) ? item.refs : [], text: oneLine(item?.text) }));
}

// The first problem that any of `checks` finds in `args`, or "".
function firstProblem(checks, ...args) {
  for (const check of checks) {
    const problem = check(...args);
    if (problem !== "") {
      return problem;
    }
  }
  return "";
}

const NEEDS_ITEMS = "a housekeeping filing needs its items: one entry with its refs and its text for each defect";
const noItems = (decision, items) => (items.length === 0 ? NEEDS_ITEMS : "");

const partialItem = (decision, items) =>
  items.some(({ refs, text: line }) => refs.length === 0 || line === "")
    ? "every item needs the refs it covers and its text"
    : "";

function longItem(decision, items) {
  const long = items.find(({ text: line }) => line.length > ITEM_LIMIT);
  const limit = `over the ${ITEM_LIMIT} one item may take: state it shorter`;
  return long ? `an item is ${long.text.length} characters, ${limit}` : "";
}

function strayRefs(decision, items) {
  const named = items.flatMap(({ refs }) => refs);
  const exact = named.length === decision.refs.length && decision.refs.every((ref) => named.includes(ref));
  return exact ? "" : "the items' refs must be the filing's refs, each in exactly one item";
}

const ITEM_CHECKS = [noItems, partialItem, longItem, strayRefs];
const itemProblem = (decision) => firstProblem(ITEM_CHECKS, decision, itemsOf(decision));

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

const titleProblem = (decision) => {
  const title = text(decision.title);
  const bad = title === "" || title.includes("\n") || title.length > TITLE_LIMIT;
  return bad ? `a filed discovery needs a one-line title under ${TITLE_LIMIT} characters` : "";
};

// A combined housekeeping issue lists its items instead of a context.
const ideaProblem = (decision) => {
  const context = decision.kind === "housekeeping" || text(decision.context) !== "";
  return text(decision.idea) === "" || !context ? "a filed discovery needs its idea and context" : "";
};

const questionProblem = ({ questions }) => {
  const bad = !Array.isArray(questions) || questions.some((question) => text(question) === "");
  return bad ? "questions must be a list of non-empty lines" : "";
};

const itemsProblem = (decision) => (decision.kind === "housekeeping" ? itemProblem(decision) : "");

function fileProblems(decision, issueText) {
  const problem =
    firstProblem([titleProblem, ideaProblem, questionProblem, itemsProblem], decision) || issueText(decision).problem;
  return problem ? [`${decision.key}: ${problem}`] : [];
}

const trackProblems = ({ key, issue }) =>
  Number.isInteger(issue) && issue > 0 ? [] : [`${key}: a tracked discovery needs the open issue's number`];

function outcomeProblems(decision, queue, issueText) {
  const kept = decision.outcome === "drop" ? [] : keptProblems(decision, queue);
  if (kept.length > 0) {
    return kept;
  }
  if (decision.outcome === "file") {
    return fileProblems(decision, issueText);
  }
  return decision.outcome === "track" ? trackProblems(decision) : [];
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

const keyProblems = (decision, keys) => {
  const used = keys.has(decision?.key);
  keys.add(decision?.key);
  return used ? [`${decision.key}: the key is used twice`] : [];
};

function refProblems(decision, { queued, decided }) {
  const refs = Array.isArray(decision?.refs) ? decision.refs : [];
  return refs.flatMap((ref) => {
    const earlier = decided.has(ref) ? [decided.get(ref)] : [];
    decided.set(ref, decision?.key);
    if (!queued.has(ref)) {
      return [`${decision.key}: ${ref} is not in the queue`];
    }
    return earlier.map((key) => `${ref} is decided by both ${key} and ${decision.key}`);
  });
}

// Every problem of one decision. A ref that is not in the queue is already a
// problem, and has no record to name the issue's sources from.
function decisionProblems(decision, at, run) {
  const shape = shapeProblems(decision, at);
  const own = [...shape, ...keyProblems(decision, run.keys), ...refProblems(decision, run)];
  const ready = shape.length === 0 && decision.refs.every((ref) => run.queued.has(ref));
  return ready ? [...own, ...outcomeProblems(decision, run.queue, run.issueText)] : own;
}

// Every check that needs no GitHub read: each queued ref is decided exactly
// once, keys are valid and unique, each outcome has what it writes, and a run
// files at most one housekeeping issue in a repository.
export function checkDecisions(queue, decisions, issueText) {
  if (!Array.isArray(decisions)) {
    return ["decisions.json has no decisions list"];
  }
  const queued = new Set(queue.records.map(({ ref }) => ref));
  const run = { queue, queued, issueText, keys: new Set(), decided: new Map() };
  const problems = decisions.flatMap((decision, at) => decisionProblems(decision, at, run));
  const missing = [...queued].filter((ref) => !run.decided.has(ref));
  const uncovered = missing.length > 0 ? [`no decision covers ${missing.join(", ")}`] : [];
  return [...problems, ...uncovered, ...housekeepingFilings(queue, decisions)];
}
