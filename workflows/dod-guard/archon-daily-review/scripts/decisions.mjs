// The checks apply runs on decisions.json against the digest, before it
// reads any live state. A problem with the file as a whole means the session
// misread its brief, so apply writes nothing. A problem with one decision
// costs only that decision: apply refuses it and makes the rest.

import { REPOSITORY, text, positive, parksIncomplete } from "./decision-values.mjs";
import { fileProblems } from "./decision-file.mjs";
export { REPOSITORY, text, positive, clip } from "./decision-values.mjs";
export { shapeProblems } from "./decision-shape.mjs";

const CONDITIONS = ["merged", "closed", "answered", "transient"];
// A run is known by the digest's own lists, whatever its id looks like: some
// workflows' runs have ids of 32 hex characters with no dashes.
export const failedRunOf = (digest, id) =>
  [...digest.failures, ...digest.open].find((entry) => entry.id === id);

const pullOrIssue = (when) =>
  REPOSITORY.test(String(when.repository)) && positive(when.number);

// An issue is its repository and its number: a run that failed on another
// repository's issue of the same number did not park this one.
function onSameIssue(when, action, digest) {
  const failed = failedRunOf(digest, when.run);
  return (
    failed !== undefined &&
    failed.project === action.repository &&
    failed.issue === action.issue
  );
}

const WHEN_SHAPES = {
  merged: { ok: pullOrIssue, needs: "repository and number" },
  closed: { ok: pullOrIssue, needs: "repository and number" },
  answered: { ok: (when) => positive(when.comment), needs: "comment" },
  transient: {
    ok: onSameIssue,
    needs: "run, a failed run in the digest on the same issue",
  },
};

function whenProblems(action, digest) {
  const when = action.when ?? {};
  if (!CONDITIONS.includes(when.type)) {
    return [`when.type must be one of ${CONDITIONS.join(", ")}`];
  }
  const { ok, needs } = WHEN_SHAPES[when.type];
  return ok(when, action, digest) ? [] : [`when ${when.type} needs ${needs}`];
}

const matchingPark = (digest, { repository, issue, comment }) =>
  digest.parks.some((park) =>
    park.repository === repository && park.issue === issue && park.comment === comment,
  );

function unparkProblems(action, digest) {
  const { repository, issue, comment } = action;
  const coverage =
    parksIncomplete(digest)
      ? ["park coverage is incomplete, so an unpark action cannot rely on the parks read"]
      : [];
  const known = matchingPark(digest, { repository, issue, comment });
  const park = `${repository}#${issue} comment ${comment}`;
  const unknown = known ? [] : [`no park in the digest matches ${park}`];
  return [...coverage, ...unknown, ...whenProblems(action, digest)];
}

function abandonProblems(action, digest) {
  if (digest.openRead?.complete === false || digest.collectionRead?.complete === false) {
    return ["open-run coverage is incomplete, so an abandon action cannot rely on the open runs read"];
  }
  return digest.open.some(({ id }) => id === action.run)
    ? []
    : [`run ${action.run} is not a failed run in the digest`];
}

const KIND_PROBLEMS = {
  unpark: unparkProblems,
  abandon: abandonProblems,
  file: fileProblems,
};
const KINDS = Object.keys(KIND_PROBLEMS);

// Why one decision cannot be made as the digest stands, or [].
export function actionProblems(action, digest, keys) {
  if (!KINDS.includes(action?.kind)) {
    return [`kind must be one of ${KINDS.join(", ")}`];
  }
  const reason = text(action.reason) === "" ? ["reason is empty"] : [];
  return [...reason, ...KIND_PROBLEMS[action.kind](action, digest, keys)];
}
