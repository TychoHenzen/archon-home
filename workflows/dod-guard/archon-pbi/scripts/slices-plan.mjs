// Checks a split before any of it is filed. refine-spec decides where a
// composite issue is cut and writes the plan; this says every way the plan
// would lose part of the request, build a slice before what it needs, or
// leave nobody to show that the parts work together. The plan:
//
//   { "slices": [{ "key", "title", "file", "labels", "gives", "lines", "needs" }],
//     "replaces": [12], "context": "1-2", "dropped": [{ "lines", "why" }],
//     "whole": { "slice", "criterion" } or { "none": "<why>" } }
//
// `file` holds the slice's spec body without its `## Request`, which
// slices-file.mjs adds. `lines` are the original's line numbers (slices-lines.mjs).
import { EPIC_LABEL } from "./epic.mjs";
import { bodyLines, lineNumbers, plainText } from "./slices-lines.mjs";
import { sectionOf } from "./spec-body.mjs";
import { CHORE, criteriaOf, examplesFrom, questionsFrom, specKind } from "./spec.mjs";

const MOST = 5;
const GIVES_LIMIT = 200;
const TITLE_LIMIT = 100;
// Lines a spec already settled, which a slice takes over word for word.
const VERBATIM = new Set(["## Examples", "## Acceptance criteria"]);
const CHECKBOX = /^\s*[-*]\s+\[[ xX]\]\s*/u;

const said = (value) => typeof value === "string" && value.trim() !== "";
const squeezed = (text) => plainText(text).replace(/\s+/gu, " ").trim();

function shapeProblems({ slices, whole }) {
  if (!Array.isArray(slices) || slices.length < 2 || slices.length > MOST) {
    return [`a split has 2 to ${MOST} slices, and this plan has ${slices?.length ?? 0}`];
  }
  const keys = slices.map(({ key }) => key);
  const problems = slices.flatMap((slice, index) =>
    ["key", "title", "gives", "lines"]
      .filter((field) => !said(slice[field]))
      .map((field) => `slice ${index + 1} has no ${field}`),
  );
  if (new Set(keys).size !== keys.length) {
    problems.push("two slices have the same key");
  }
  if (!said(whole?.none) && !(said(whole?.slice) && said(whole?.criterion))) {
    problems.push('"whole" names neither the slice and criterion that show the parts together, nor why none has to');
  }
  return problems;
}

function textProblems({ key, title, gives }) {
  return [
    [title.length > TITLE_LIMIT, `its title is over ${TITLE_LIMIT} characters`],
    [gives.length > GIVES_LIMIT, `its "gives" is over ${GIVES_LIMIT} characters`],
    [/[\r\n]/u.test(title + gives), 'its title and its "gives" must each be one line'],
  ].flatMap(([wrong, why]) => (wrong ? [`${key}: ${why}`] : []));
}

// Only a split that already has its most slices may leave one still too big: that
// slice is an epic, so refinement splits it again when its turn comes.
function labelProblems({ key, labels }, known, full) {
  const count = (start) => labels.filter((label) => label.startsWith(start)).length;
  return [
    [count("Prio ") !== 1, "it needs exactly one priority label"],
    [count("Effort ") !== 1 || (labels.includes(EPIC_LABEL) && !full), `it needs exactly one effort label, below ${EPIC_LABEL}`],
    [labels.length < 3, "it needs at least one standard label"],
    ...labels.map((label) => [!known.includes(label), `the repository has no label ${label}`]),
  ].flatMap(([wrong, why]) => (wrong ? [`${key}: ${why}`] : []));
}

function exampleProblem(body) {
  if (specKind(body) === CHORE) {
    return "";
  }
  try {
    return examplesFrom(body).length === 0 ? "it is no chore and has no example" : "";
  } catch (error) {
    return error.message;
  }
}

function bodyProblems({ key, body }) {
  const own = ["## Request", "## Implementation notes"].filter((heading) => sectionOf(body, heading) !== "");
  return [
    !/^<!-- archon:spec kind=/u.test(body.trimStart()) && "its body does not start with the archon:spec line",
    criteriaOf(body).length === 0 && "its body has no checkbox under ## Acceptance criteria",
    own.length > 0 && `its body must leave ${own.join(" and ")} to the script`,
    exampleProblem(body),
    ...questionsFrom(body).problems,
  ]
    .filter(Boolean)
    .map((why) => `${key}: ${why}`);
}

// Each slice may only wait for slices before it, so no two can wait for each other.
function orderProblems(slices) {
  const earlier = new Set();
  return slices.flatMap(({ key, needs }) => {
    const late = needs.filter((need) => !earlier.has(need));
    earlier.add(key);
    return late.map((need) => `${key} needs ${need}, which is not a slice listed before it`);
  });
}

function reached(slices, key) {
  const needs = new Map(slices.map((slice) => [slice.key, slice.needs]));
  const seen = new Set();
  const visit = (one) => {
    if (!seen.has(one)) {
      seen.add(one);
      (needs.get(one) ?? []).forEach(visit);
    }
  };
  visit(key);
  return seen;
}

// The slice that shows the parts together must be built after all the others.
function wholeProblems(slices, whole) {
  if (said(whole.none)) {
    return [];
  }
  const slice = slices.find(({ key }) => key === whole.slice);
  if (slice === undefined) {
    return [`"whole" names ${whole.slice}, which is no slice`];
  }
  const seen = reached(slices, slice.key);
  const missed = slices.filter(({ key }) => !seen.has(key)).map(({ key }) => key);
  const listed = criteriaOf(slice.body).map(squeezed).includes(squeezed(whole.criterion));
  return [
    missed.length > 0 && `${slice.key} shows the parts together, so it must need ${missed.join(", ")} too`,
    !listed && `${slice.key} has no acceptance line that reads "${whole.criterion}"`,
  ].filter(Boolean);
}

// Who takes each line: slice keys, or null for context and dropped lines.
function takers({ slices, context, dropped = [] }) {
  const taken = new Map();
  const add = (lines, key) => lineNumbers(lines).forEach((line) => taken.set(line, [...(taken.get(line) ?? []), key]));
  slices.forEach(({ key, lines }) => add(lines, key));
  [context, ...dropped.map(({ lines }) => lines)].forEach((lines) => add(lines, null));
  return taken;
}

// How the slices `keys` fail a line that the original spec had settled: they
// take it over word for word, and only one of them delivers a result.
function settledProblems({ number, text }, keys, bodies) {
  const words = squeezed(text.replace(CHECKBOX, ""));
  const lost = keys.filter((key) => !bodies.get(key)?.includes(words));
  const result = CHECKBOX.test(text) && !words.startsWith("Keeps:");
  return [
    ...lost.map((key) => `${key} takes line ${number} but its body does not hold it word for word`),
    ...(result && keys.length > 1
      ? [`line ${number} is one result, so one slice delivers it, not ${keys.join(" and ")}`]
      : []),
  ];
}

function lineProblems(original, plan) {
  const lines = bodyLines(original);
  const taken = takers(plan);
  const bodies = new Map(plan.slices.map(({ key, body }) => [key, squeezed(body)]));
  const counted = lines.filter(({ counts }) => counts);
  const settled = specKind(original) === null ? [] : counted.filter(({ section }) => VERBATIM.has(section));
  const keysOf = ({ number }) => (taken.get(number) ?? []).filter((key) => key !== null);
  return [
    ...[...taken.keys()]
      .filter((line) => line < 1 || line > lines.length)
      .map((line) => `the issue has no line ${line}`),
    ...counted
      .filter(({ number }) => !taken.has(number))
      .map(({ number, text }) => `no slice takes line ${number}: ${text.trim()}`),
    ...settled.flatMap((line) => settledProblems(line, keysOf(line), bodies)),
  ];
}

// A result an earlier pass settled is never background: it goes to a slice, or
// is dropped with a reason the owner reads.
function contextProblems(original, context) {
  const wanted = new Set(lineNumbers(context));
  return bodyLines(original)
    .filter(({ number, counts, section }) => counts && wanted.has(number) && VERBATIM.has(section))
    .map(({ number }) => `line ${number} is part of the spec's results, so it cannot be context`);
}

const replacesProblems = (replaces = []) =>
  Array.isArray(replaces) && replaces.every((number) => Number.isInteger(number) && number > 0)
    ? []
    : ['"replaces" must be a list of issue numbers'];

const droppedProblems = (dropped = []) =>
  dropped.filter(({ why }) => !said(why)).map(({ lines }) => `lines ${lines} are dropped with no reason`);

// Every fault of the plan, or [] for one that may be filed. `plan.slices`
// carry their `body`, `original` is the issue's body, and `known` the names of
// the repository's labels.
export function planProblems(plan, { original, known }) {
  const shape = shapeProblems(plan);
  if (shape.length > 0) {
    return shape;
  }
  return [
    ...plan.slices.flatMap((slice) => [...textProblems(slice), ...labelProblems(slice, known, plan.slices.length === MOST), ...bodyProblems(slice)]),
    ...orderProblems(plan.slices),
    ...wholeProblems(plan.slices, plan.whole),
    ...droppedProblems(plan.dropped),
    ...replacesProblems(plan.replaces),
    ...(specKind(original) === null ? [] : contextProblems(original, plan.context)),
    ...lineProblems(original, plan),
  ];
}
