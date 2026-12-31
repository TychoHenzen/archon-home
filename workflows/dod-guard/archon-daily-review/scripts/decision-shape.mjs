import { text, parksIncomplete } from "./decision-values.mjs";

const AREAS = ["trigger", "workflow", "failure", "park", "other"];
const FINDING_FIELDS = ["area", "subject", "finding", "recommendation"];
const OWNER_FIELDS = ["repository", "question", "recommended", "why"];
const UNPLACED = "repository and issue must name one of the digest's parks";

function noteProblems(list, name, fields) {
  if (!Array.isArray(list)) return [`${name} must be a list`];
  return list.flatMap((item, index) => {
    const missing = fields.filter((field) => text(item?.[field]) === "");
    return missing.length > 0
      ? [`${name}[${index}]: ${missing.join(", ")} must be filled`]
      : [];
  });
}

const areaProblems = (findings) =>
  (Array.isArray(findings) ? findings : []).flatMap((finding, index) =>
    AREAS.includes(finding?.area)
      ? []
      : [`findings[${index}]: area must be one of ${AREAS.join(", ")}`],
  );

// Answering on the issue is what releases a park, so a question the owner
// cannot place on its issue cannot be acted on.
const ownerProblems = (owner, digest) => {
  const incomplete = parksIncomplete(digest);
  return (Array.isArray(owner) ? owner : []).flatMap((entry, index) => {
    if (incomplete) {
      return [`owner[${index}]: park coverage is incomplete, so the owner action cannot rely on the parks read`];
    }
    const parked = digest.parks.some(
      ({ repository, issue }) =>
        repository === entry?.repository && issue === entry?.issue,
    );
    return parked ? [] : [`owner[${index}]: ${UNPLACED}`];
  });
};

// Problems with the file as a whole. A problem with one decision is not one
// of them.
export function shapeProblems(digest, decisions) {
  if (!decisions || typeof decisions !== "object") {
    return ["decisions.json is not an object"];
  }
  if (!Array.isArray(decisions.actions)) return ["actions must be a list"];
  const { findings, owner, summary } = decisions;
  return [
    ...noteProblems(findings, "findings", FINDING_FIELDS),
    ...areaProblems(findings),
    ...noteProblems(owner, "owner", OWNER_FIELDS),
    ...ownerProblems(owner, digest),
    ...(text(summary) === "" ? ["summary is empty"] : []),
  ];
}
