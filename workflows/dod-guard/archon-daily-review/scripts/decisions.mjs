// The checks apply runs on decisions.json against the digest, before it
// reads any live state. A problem with the file as a whole means the session
// misread its brief, so apply writes nothing. A problem with one decision
// costs only that decision: apply refuses it and makes the rest.

export const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const KEY = /^[a-z0-9][a-z0-9-]{2,80}$/u;
const TITLE_LIMIT = 200;
const CONDITIONS = ["merged", "closed", "answered", "transient"];
const AREAS = ["trigger", "workflow", "failure", "park", "other"];
const FINDING_FIELDS = ["area", "subject", "finding", "recommendation"];
const OWNER_FIELDS = ["repository", "question", "recommended", "why"];
const UNPLACED = "repository and issue must name one of the digest's parks";

export const text = (value) =>
  typeof value === "string" ? value.trim() : "";
export const positive = (value) => Number.isInteger(value) && value > 0;
// A value as trimmed text of at most `max` characters, for the digest.
export const clip = (value, max) => {
  const whole = String(value ?? "").trim();
  return whole.length > max ? `${whole.slice(0, max)}...` : whole;
};

const isStringList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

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

function unparkProblems(action, digest) {
  const { repository, issue, comment } = action;
  const coverage =
    digest.parkRead?.complete === false || digest.collectionRead?.complete === false
      ? ["park coverage is incomplete, so an unpark action cannot rely on the parks read"]
      : [];
  const known = digest.parks.some(
    (park) =>
      park.repository === repository &&
      park.issue === issue &&
      park.comment === comment,
  );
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

// Each check a file decision must pass, and the reason it is refused for.
// keys holds the keys of the sound file decisions before it, so of two that
// share a key the earlier is made.
const FILE_CHECKS = [
  {
    ok: ({ repository }, { digest }) => digest.writable.includes(repository),
    why: ({ repository }) =>
      `${repository} is not a repository this run may file on`,
  },
  // A missing key fails here, rather than being filed as the text "undefined".
  {
    ok: ({ key }) => typeof key === "string" && KEY.test(key),
    why: () => "key must be 3 to 81 lowercase letters, digits and hyphens",
  },
  {
    ok: ({ title }) => text(title) !== "" && text(title).length <= TITLE_LIMIT,
    why: () => `title must be 1 to ${TITLE_LIMIT} characters`,
  },
  {
    ok: ({ idea, context }) => text(idea) !== "" && text(context) !== "",
    why: () => "idea and context must be filled",
  },
  {
    ok: ({ questions }) => questions === undefined || isStringList(questions),
    why: () => "questions must be a list of strings",
  },
  {
    ok: ({ key }, { keys }) => !keys.has(key),
    why: ({ key }) => `key ${key} is used by an earlier file action`,
  },
];

const fileProblems = (action, digest, keys) =>
  [
    ...(digest.window?.complete === false
      ? ["run-window coverage is incomplete, so a file action cannot rely on the runs read"]
      : []),
    ...(digest.collectionRead?.complete === false
      ? ["collection coverage is incomplete, so a file action cannot rely on all collected evidence"]
      : []),
    ...FILE_CHECKS.filter(({ ok }) => !ok(action, { digest, keys })).map(
      ({ why }) => why(action),
    ),
  ];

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
const ownerProblems = (owner, digest) =>
  (Array.isArray(owner) ? owner : []).flatMap((entry, index) => {
    if (digest.parkRead?.complete === false || digest.collectionRead?.complete === false) {
      return [`owner[${index}]: park coverage is incomplete, so the owner action cannot rely on the parks read`];
    }
    const parked = digest.parks.some(
      ({ repository, issue }) =>
        repository === entry?.repository && issue === entry?.issue,
    );
    return parked ? [] : [`owner[${index}]: ${UNPLACED}`];
  });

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
