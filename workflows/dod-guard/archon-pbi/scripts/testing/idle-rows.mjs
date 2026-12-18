// The Project as the stubbed GitHub of the idle-fire tests (idle-github.mjs) holds it, and the snapshot a
// whole read of it takes. A row is one issue: `{ number, status, state, issue, parent, pull }`. `issue` holds
// what the closure snapshot records beyond that (comments, blockers, body, children), `parent` names the
// issue it is a sub-issue of, `pull` gives the root an open pull request on its codex/<number>-x branch, and `branch` gives it that branch alone.
import { importDodGuard } from "../../../archon-shared/scripts/dod-guard.mjs";
import { stuckPark, waitPark } from "../parks.mjs";
import { issue as plainIssue, item as plainItem, REPO } from "./fake-project.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

export { REPO };
export const reference = (number) => ({ repository: REPO, number });

// fake-project.mjs's item with the Parent issue field naming `parent`.
const item = (number, status, parent) => {
  const made = plainItem(number, status);
  const named = (field) => (field.name === "Parent issue" && parent ? { ...field, value: reference(parent) } : field);
  return { ...made, fields: made.fields.map(named) };
};

// The sub-issues of `row`: the ones it names itself, or the rows that name it as their parent.
export const childrenOf = (rows, row) =>
  row.issue?.children ?? rows.filter(({ parent }) => parent === row.number).map(({ number }) => reference(number));

const issue = (rows, row) => ({
  ...plainIssue(row.number, {
    state: row.state,
    state_reason: row.state === "closed" ? "not_planned" : null,
    body: null,
    parent: row.parent ? reference(row.parent) : null,
  }),
  ...row.issue,
  children: childrenOf(rows, row),
});

// A Project on which no queue has work: every issue closed and Done.
export const finished = (size) =>
  Array.from({ length: size }, (_, index) => ({ number: index + 1, status: "Done", state: "closed" }));

// An open Todo issue that its newest comment parks, as the owner's token writes parks.
function held(number, { blocked, unblocks_when: unblocksWhen }) {
  const body = renderParkedRecord({ blocked, unblocksWhen });
  const comments = [{ id: number, author_association: "OWNER", body }];
  return { number, status: "Todo", state: "open", issue: { comments } };
}

// The Project `finished` gives, and a held pair for every 25 issues: a root that waits for the other to
// close, and the other, held for good. No queue takes either, and the build queue's sweep reads both each
// fire.
export function parked(size) {
  const roots = Array.from({ length: size / 25 }, (_, at) => 1001 + 2 * at);
  const pairs = roots.flatMap((root) => [
    held(root, waitPark(`#${root + 1}`, "it builds on it")),
    held(root + 1, stuckPark("review-pr stopped again")),
  ]);
  return [...finished(size), ...pairs];
}

const branch = (number, pull) => ({ name: `codex/${number}-x`, openPullRequest: pull });

// The snapshot a whole read of `rows` takes.
export function snapshotOf(rows) {
  return {
    repository: REPO,
    defaultBranch: "main",
    items: rows.map(({ number, status, parent }) => item(number, status, parent)),
    issues: rows.map((row) => issue(rows, row)),
    pullRequests: [],
    branches: rows.filter((row) => row.pull || row.branch).map(({ number, pull }) => branch(number, pull === true)),
    epics: [],
  };
}
