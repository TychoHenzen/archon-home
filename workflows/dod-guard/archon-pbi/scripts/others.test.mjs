import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { gistOf, otherIssues } from "./others.mjs";
import { classify } from "./queue.mjs";

const OTHERS = fileURLToPath(new URL("./others.mjs", import.meta.url));
const REPO = "o/r";
const item = (number, status, pulls = []) => ({
  id: `I${number}`,
  contentType: "Issue",
  repository: REPO,
  content: { number, repository: REPO },
  fields: [
    { name: "Status", value: status },
    { name: "Parent issue", value: null },
    { name: "Linked pull requests", value: pulls },
  ],
});
const issue = (number, fields = {}) => ({
  number,
  repository: REPO,
  state: "open",
  state_reason: null,
  title: `issue ${number}`,
  body: `Idea ${number}.`,
  parent: null,
  children: [],
  blockedBy: [],
  comments: [],
  ...fields,
});
const supersedes = (numbers) => `Idea.\n\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n${JSON.stringify(numbers)}\n\`\`\`\n`;

// #5 is the root being refined. #1 is older and replaced by #4's record, #2
// waits on #1, #3 is being built, and #6 is closed.
const snapshot = {
  repository: REPO,
  defaultBranch: "main",
  today: "2026-12-04",
  items: [
    item(1, "Backlog"),
    item(2, "Backlog"),
    item(3, "In Progress"),
    item(4, "Backlog"),
    item(5, "Backlog"),
    item(6, "Done"),
  ],
  issues: [
    issue(1),
    issue(2, { blockedBy: [{ repository: REPO, number: 1 }, { repository: "x/y", number: 9 }] }),
    issue(3),
    issue(4, { body: supersedes([1]) }),
    issue(5),
    issue(6, { state: "closed", state_reason: "completed" }),
  ],
  pullRequests: [],
  branches: [{ name: "codex/3-build", openPullRequest: true }],
};

test("lists every other open root oldest first, with what started and what holds it", () => {
  const others = otherIssues(snapshot, classify(snapshot), 5);
  assert.deepEqual(
    others.map(({ number }) => number),
    [1, 2, 3, 4],
    "the root being refined and the closed one are left out",
  );
  const [first, second, third, fourth] = others;
  assert.deepEqual(first.held, ["issue #1 is superseded by #4"]);
  assert.equal(first.started, "");
  assert.deepEqual(second.blockedBy, ["#1", "x/y#9"]);
  assert.ok(second.held.length > 0, "an open blocker holds #2");
  assert.equal(third.started, "In Progress");
  assert.deepEqual(third.held, [], "work under way is not held");
  assert.equal(fourth.status, "Backlog");
  assert.equal(fourth.subIssues, 0);
});

test("a branch or a linked pull request counts as started before In Progress", () => {
  const backlog = {
    ...snapshot,
    items: snapshot.items.map((found) => (found.content.number === 3 ? item(3, "Backlog") : found)),
  };
  const classified = classify(backlog);
  assert.equal(otherIssues(backlog, classified, 5)[2].started, "branch codex/3-build");
  // The classifier refuses a linked pull request the snapshot does not
  // carry, so this one is checked against the classification above.
  const withPull = {
    ...backlog,
    branches: [],
    items: backlog.items.map((found) =>
      found.content.number === 3 ? item(3, "Backlog", [{ repository: REPO, number: 30 }]) : found,
    ),
  };
  assert.equal(otherIssues(withPull, classified, 5)[2].started, "pull request #30");
});

test("the gist of a spec is its goal, of any other body its opening prose", () => {
  const spec = [
    "<!-- archon:spec kind=feature -->",
    "",
    "## Request",
    "",
    "> ## Old heading",
    "> The original words.",
    "",
    "## Goal",
    "",
    "A player sells a reactor core",
    "to a hazmat buyer.",
    "",
    "## Examples",
  ].join("\r\n");
  assert.equal(gistOf(spec), "A player sells a reactor core to a hazmat buyer.");
  assert.equal(gistOf("## Idea\n\n> Quoted   words\n<!-- note -->\nand more."), "Quoted words and more.");
  assert.equal(gistOf("## Goal\n\nLast section."), "Last section.");
  const long = gistOf(`${"word ".repeat(100)}end`);
  assert.ok(long.endsWith("...") && long.length <= 243, `clipped at a word: ${long.length}`);
  assert.equal(gistOf(undefined), "");
});

test("the list command reads the run's snapshot and refuses a bad issue", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, "annotated.json"), JSON.stringify(snapshot));
  const run = (issueArg) => spawnSync(process.execPath, [OTHERS, "list", `--dir=${dir}`, issueArg], { encoding: "utf8" });
  const listed = run("--issue=5");
  assert.equal(listed.status, 0, listed.stderr);
  const { repository, issue: number, others } = JSON.parse(listed.stdout);
  assert.equal(repository, REPO);
  assert.equal(number, 5);
  assert.equal(others.length, 4);
  const refused = run("--issue=-x");
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /--issue must be an issue number/u);
});
