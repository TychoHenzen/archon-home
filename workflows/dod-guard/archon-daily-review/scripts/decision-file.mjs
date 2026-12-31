import { text } from "./decision-values.mjs";

const KEY = /^[a-z0-9][a-z0-9-]{2,80}$/u;
const TITLE_LIMIT = 200;
const isStringList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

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

export const fileProblems = (action, digest, keys) =>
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

