// What the queues do with a split that stopped halfway (slices-file.mjs): no
// queue builds the original whole beside its slices, and none takes a slice
// while its siblings may be missing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { otherIssues } from "./others.mjs";
import { classify } from "./queue.mjs";
import { pickRoot } from "./route.mjs";
import { issue, item, project, REPO } from "./testing/fake-project.mjs";

const split = {
  id: 1,
  body: "## Split into separate issues\n\n<!-- pbi-split -->\n\n- #11 a\n- #12 b\n",
  author_association: "OWNER",
};
const spec =
  "<!-- archon:spec kind=chore -->\n\n## Goal\n\nx\n\n## Acceptance criteria\n\n- [ ] `npm run lint` exits 0\n";
const replaces = `${spec}\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n[10]\n\`\`\`\n`;
const marked = `${spec}\n<!-- pbi-slice-unreleased of=#10 key=abc -->\n`;
const behind = { blockedBy: [{ repository: REPO, number: 10, state: "open" }] };

// The original #10 with its two slices, whose bodies are `first` and `second`.
function board({ status = "Backlog", comments = [split], first = replaces, second = replaces, link = {}, pulls = [] }) {
  const base = project();
  return {
    ...base,
    items: [item(10, status, pulls), item(11, "Backlog"), item(12, "Backlog")],
    issues: [
      issue(10, { body: spec, comments }),
      issue(11, { body: first, ...link }),
      issue(12, { body: second, ...link }),
    ],
  };
}

const read = (taken) => classify(taken, { flow: "spec", repository: REPO });
const rootOf = ({ groups }, number) => groups.find(({ rootIssueNumber }) => rootIssueNumber === number);
const pick = (queue, classified) => pickRoot(queue, classified, { readiness: new Map() }).issue;

test("a finished split holds the original, and refinement goes on to the slices", () => {
  for (const status of ["Backlog", "Todo"]) {
    const classified = read(board({ status }));
    assert.equal(rootOf(classified, 10).kind, "hold");
    assert.equal(pick("build", classified), null);
    assert.equal(pick("refine", classified), 11);
  }
});

test("a split whose records are missing, in full or in part, goes back to refinement and is never built", () => {
  for (const second of [spec, marked]) {
    for (const first of [replaces, spec]) {
      const classified = read(board({ status: "Todo", first, second }));
      assert.equal(rootOf(classified, 10).kind, "needs-refinement");
      assert.match(
        rootOf(classified, 10).reasons[0],
        /#10 was split, but not every new issue is marked as replacing it/u,
      );
      assert.equal(pick("build", classified), null);
      assert.equal(pick("refine", classified), 10);
    }
  }
});

test("no queue takes an unreleased slice, linked behind the original or not, and even once that has closed", () => {
  const unreleased = { comments: [], first: marked, second: marked };
  const closed = board({ ...unreleased, status: "Done" });
  closed.issues[0] = { ...closed.issues[0], state: "closed", state_reason: "not_planned" };
  const boards = [
    [board({ ...unreleased, link: behind }), 10],
    [board(unreleased), 10],
    [closed, null],
  ];
  for (const [taken, picked] of boards) {
    const classified = read(taken);
    assert.equal(pick("refine", classified), picked);
    for (const number of [11, 12]) {
      assert.equal(rootOf(classified, number).kind, "hold");
      assert.equal(rootOf(classified, number).ahead, "");
    }
  }
});

test("refine-spec is not shown a stopped split's leftovers as other requests", () => {
  const taken = board({ comments: [], first: marked, second: marked, link: behind });
  assert.deepEqual(otherIssues(taken, read(taken), 10), []);
});
