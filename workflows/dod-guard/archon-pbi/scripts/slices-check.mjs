// Everything that must hold before a split files its first issue
// (slices-file.mjs): the original may be split, and its plan has no fault.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { labelNames, readOriginal, startedAs } from "./slices-github.mjs";
import { bodyLines, lineNumbers } from "./slices-lines.mjs";
import { planProblems } from "./slices-plan.mjs";
import { partRequest, replacedBy, splitText, wholeRequest, withRequest } from "./slices-text.mjs";
import { specKind } from "./spec.mjs";
import { wasSplit } from "./split-state.mjs";

const { CAPS } = await importDodGuard("lib", "github-text.mjs");
const { misreadProblem } = await importDodGuard("lib", "cp1252-misread.mjs");

// What release adds to a body: the mark leaves and the supersedes record comes.
const RECORD_ROOM = 200;
const BODY_CAP = CAPS.issueBody - RECORD_ROOM;
const ISSUE_ROOM = 9_999_999;

function refusal(run, at, original) {
  if (String(original.state).toLowerCase() !== "open") {
    return "it is closed";
  }
  if (wasSplit(original.comments)) {
    return "it was split already, so run finish instead";
  }
  try {
    replacedBy(original.body, at.repository);
  } catch (error) {
    return error.message;
  }
  return original.children > 0 ? "it has sub-issues" : startedAs(run, at);
}

// The slice's whole body. A request too long to quote whole beside the
// slice's own sections is cut to the lines the slice delivers and the context.
function composed(slice, { issue, original, context }) {
  const whole = withRequest(slice.body, wholeRequest(original));
  if (specKind(original) !== null || whole.length <= BODY_CAP) {
    return whole;
  }
  const wanted = new Set([...lineNumbers(context), ...lineNumbers(slice.lines)]);
  const lines = bodyLines(original).filter(({ number }) => wanted.has(number));
  return withRequest(
    slice.body,
    partRequest(
      issue,
      lines.map(({ text }) => text),
    ),
  );
}

function textFaults(slices, comment) {
  const over = slices
    .filter(({ body }) => body.length > BODY_CAP)
    .map(({ key, body }) => `${key}: its body with the request is ${body.length} characters, over ${BODY_CAP}`);
  const said = `the comment on the issue is ${comment.length} characters, over ${CAPS.comment}`;
  const long = comment.length > CAPS.comment ? [said] : [];
  const texts = [comment, ...slices.map(({ body }) => body)];
  return [...over, ...long, ...texts.map((text) => misreadProblem(text, "the split")).filter(Boolean)];
}

function refuse(issue, problems) {
  if (problems.length > 0) {
    throw new Error(`#${issue} cannot be split this way, and nothing was filed:\n- ${problems.join("\n- ")}`);
  }
}

// The slices with their whole bodies, or a throw that names every fault.
function checked(run, { at, plan, original }) {
  const slices = plan.slices?.map((slice) => ({ needs: [], labels: [], body: "", ...slice }));
  const known = labelNames(run, at.repository);
  refuse(at.issue, planProblems({ ...plan, slices }, { original: original.body, known }));
  const whole = slices.map((slice) => ({
    ...slice,
    body: composed(slice, { issue: at.issue, original: original.body, context: plan.context }),
  }));
  const comment = splitText({ ...plan, slices: whole.map((slice) => ({ ...slice, number: ISSUE_ROOM })) });
  refuse(at.issue, textFaults(whole, comment));
  return whole;
}

// The original and the checked slices, or a throw that says why it cannot be split so.
export function ready(run, { repository, issue, plan }) {
  const at = { repository, issue };
  const original = readOriginal(run, at);
  const why = refusal(run, at, original);
  if (why !== "") {
    throw new Error(`#${issue} cannot be split: ${why}`);
  }
  return { at, original, slices: checked(run, { at, plan, original }) };
}

// Everything fileSlices checks, with nothing written.
export function checkSlices(run, given) {
  const { slices } = ready(run, given);
  return { ok: true, slices: slices.map(({ key, title, body }) => ({ key, title, length: body.length })) };
}
