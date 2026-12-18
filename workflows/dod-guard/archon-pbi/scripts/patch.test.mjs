import assert from "node:assert/strict";
import { test } from "node:test";
import { readDetails } from "./details.mjs";
import { patchSnapshot } from "./patch.mjs";
import { snapshotOf } from "./testing/idle-rows.mjs";

const REPO = "o/r";
const rows = [
  { number: 1, status: "Todo", state: "open" },
  { number: 2, status: "Backlog", state: "open" },
  { number: 3, status: "Done", state: "closed" },
];
const read = (number, over = {}) => ({
  number,
  state: "OPEN",
  title: `issue ${number}`,
  body: "",
  labels: { nodes: [] },
  comments: { totalCount: 0, nodes: [] },
  parent: null,
  subIssues: { totalCount: 0, nodes: [] },
  blockedBy: { totalCount: 0, nodes: [] },
  ...over,
});
const change = (number, status = "Todo", over = {}) => {
  return { number, status, parent: null, was: { status, parent: null }, ...over };
};
const patch = (changed, details) => {
  return patchSnapshot(snapshotOf(rows), { repository: REPO, changed, details: new Map(details) });
};
const named = (number) => ({ number, repository: { nameWithOwner: REPO } });

test("a patch replaces what GitHub shows of the issue, in the shapes the closure snapshot records", () => {
  const comments = { totalCount: 1, nodes: [{ databaseId: 7, body: "hi", authorAssociation: "OWNER" }] };
  const blockedBy = { totalCount: 1, nodes: [{ ...named(2), state: "OPEN" }] };
  const labels = { nodes: [{ name: "Effort 13 - Epic" }] };
  const issue = read(1, { title: "new", body: "text", comments, blockedBy, labels });
  const { snapshot } = patch([change(1)], [[1, issue]]);
  const found = snapshot.issues[0];
  assert.deepEqual([found.title, found.body], ["new", "text"]);
  assert.deepEqual(found.comments, [{ id: 7, body: "hi", author_association: "OWNER" }]);
  assert.deepEqual(found.blockedBy, [{ repository: REPO, number: 2, state: "open" }]);
  assert.deepEqual(snapshot.epics, [1]);
  assert.equal(patch([change(1)], [[1, read(1)]]).snapshot.issues[0].body, null, "an empty body reads as REST's null");
});

test("a patch moves the Status and the Parent issue of the issue's item when they moved", () => {
  const moved = change(2, "Todo", { parent: 1, was: { status: "Backlog", parent: null } });
  const child = read(2, { parent: named(1) });
  const mother = read(1, { subIssues: { totalCount: 1, nodes: [named(2)] } });
  const { snapshot } = patch([change(1), moved], [[1, mother], [2, child]]);
  const values = snapshot.items[1].fields.slice(0, 2).map(({ value }) => value);
  assert.deepEqual(values, ["Todo", { repository: REPO, number: 1 }]);
  assert.deepEqual(snapshot.issues[0].children, [{ repository: REPO, number: 2 }]);
});

test("a patch that cannot place a change says so, and the whole Project is read", () => {
  const says = (changed, details, pattern) => assert.match(patch(changed, details).whole, pattern);
  says([change(9)], [[9, read(9)]], /lacks #9/u);
  says([change(1)], [[1, read(1, { state: "CLOSED" })]], /#1 was closed or reopened/u);
  says([change(1)], [[1, read(1, { comments: { totalCount: 101, nodes: [] } })]], /more than 100 comments/u);
  const adopted = change(1, "Todo", { parent: 2 });
  says([adopted], [[1, read(1, { parent: named(2) })]], /one end/u);
  says([change(1, null, { was: { status: "Todo", parent: null } })], [[1, read(1)]], /cannot take its Status/u);
});

test("the read of changed issues asks for each issue once and fails when GitHub leaves one out", () => {
  const asked = [];
  const gh = (args) => {
    asked.push(args.find((arg) => arg.startsWith("query=")));
    return JSON.stringify({ data: { repository: { i4: read(4), i5: read(5) } } });
  };
  const details = readDetails(REPO, [4, 5], { gh });
  assert.deepEqual([...details.keys()], [4, 5]);
  assert.match(asked[0], /i4: issue\(number: 4\) \{ \.\.\.Fields \}\n\s+i5: issue\(number: 5\)/u);
  assert.throws(() => readDetails(REPO, [4, 6], { gh }), /without #6/u);
});
