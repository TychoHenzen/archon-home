// The read of the issues that changed since a saved Project snapshot (changes.mjs). One GraphQL query
// reads each of them as dod-guard's closure snapshot records an issue: its state, title, body, labels,
// comments, parent, sub-issues and blockers. patch.mjs applies the answer to the saved snapshot.
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";

// The most comments, sub-issues or blockers one read holds. An issue with more is read in full.
export const PAGE = 100;

const FIELDS = `fragment Fields on Issue {
  number
  state
  title
  body
  labels(first: 50) { nodes { name } }
  comments(first: ${PAGE}) { totalCount nodes { databaseId body authorAssociation } }
  parent { number repository { nameWithOwner } }
  subIssues(first: ${PAGE}) { totalCount nodes { number repository { nameWithOwner } } }
  blockedBy(first: ${PAGE}) { totalCount nodes { number state repository { nameWithOwner } } }
}`;

// The query that reads `numbers`, one alias each. The numbers are the watch's own integers.
function detailQuery(numbers) {
  const reads = numbers.map((number) => `i${Number(number)}: issue(number: ${Number(number)}) { ...Fields }`);
  const open = "query($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {";
  return `${open}\n    ${reads.join("\n    ")}\n  }\n}\n${FIELDS}`;
}

// Fifty issues with a hundred comments each come to megabytes, past spawnSync's default buffer.
const ghRead = ghCalls({
  failure: (args, said) => `gh could not read the changed issues: ${said}`,
  options: { maxBuffer: 256 * 1024 * 1024 },
});

// The issues `numbers` of `repository` as GraphQL has them, by number. Throws when gh fails or GitHub
// answers without one of them. `gh` is the tests' seam.
export function readDetails(repository, numbers, { gh = ghRead } = {}) {
  const [owner, name] = String(repository).split("/");
  const query = `query=${detailQuery(numbers)}`;
  const found = JSON.parse(gh(["api", "graphql", "-f", query, "-f", `owner=${owner}`, "-f", `name=${name}`]));
  const read = (number) => {
    const issue = found?.data?.repository?.[`i${number}`];
    if (!issue) {
      throw new Error(`GitHub answered the read of the changed issues without #${number}`);
    }
    return [number, issue];
  };
  return new Map(numbers.map(read));
}
