// A split files every slice or none that a queue can take, wherever it stops.
import assert from "node:assert/strict";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { wasSplit } from "./epic.mjs";
import { checkSlices } from "./slices-check.mjs";
import { clearLeftovers, fileSlices, finishSlices } from "./slices-file.mjs";
import { replacedBy, unreleased } from "./slices-text.mjs";
import { issueOf, fakeGitHub, REPO } from "./testing/slices-github.mjs";
import { board, planOf, REQUEST } from "./testing/slices-issue.mjs";

const given = (t, plan = planOf()) => ({ repository: REPO, issue: 10, plan, scratch: scratch(t) });
const open = ({ issues }) => [...issues.values()].filter(({ state, number }) => state === "open" && number > 11);

// What a finished split leaves: two live slices that replace #10, the second
// waiting for the first, both waiting for what #10 waited for.
function assertSplit(state) {
  const [first, second, ...more] = open(state);
  assert.deepEqual(more, []);
  for (const slice of [first, second]) {
    assert.equal(slice.status, "Backlog");
    assert.deepEqual(replacedBy(slice.body, REPO), [10]);
    assert.equal(unreleased(slice.body), null);
    assert.ok(
      slice.body.includes("> A box should show the value of the items inside it."),
      "the request is quoted whole",
    );
  }
  assert.deepEqual(first.blockedBy, [7]);
  assert.deepEqual(second.blockedBy, [7, first.number]);
  const original = state.issues.get(10);
  assert.equal(original.comments.filter((comment) => wasSplit([comment])).length, 1);
  assert.equal(original.body, REQUEST);
  assert.equal(original.state, "open");
}

test("a composite issue becomes one issue per slice, and the original is left to be replaced", (t) => {
  const { run, state } = fakeGitHub(board());
  const done = fileSlices(run, given(t));
  assertSplit(state);
  assert.deepEqual(
    done.slices.map(({ number }) => number),
    [12, 13],
  );
  const [{ body }] = state.issues.get(10).comments;
  assert.match(body, /^- #12 The player reads the worth of boxes\. .* Effort 3 - Medium\.$/mu);
  assert.match(body, /^- #13 .* It waits for #12\.$/mu);
  assert.match(body, /#13 is built last and shows that the parts work together: E2:/u);
});

test("a run that dies at any write is finished by the next one, with no slice lost or live early", (t) => {
  const whole = fakeGitHub(board());
  fileSlices(whole.run, given(t));
  for (let stop = 0; stop < whole.state.writes; stop += 1) {
    const { run, state } = fakeGitHub(board(), { stopAfter: stop });
    assert.throws(() => fileSlices(run, given(t)), /HTTP 502/u, `write ${stop + 1}`);
    const stands = wasSplit(state.issues.get(10).comments);
    if (!stands) {
      for (const slice of open(state).slice(0, -1)) {
        assert.ok(slice.blockedBy.includes(10), `after ${stop} writes #${slice.number} waits for the original`);
      }
    }
    state.stopAfter = Infinity;
    (stands ? finishSlices : fileSlices)(run, given(t));
    assertSplit(state);
    assert.equal(state.issues.size, 6, `after ${stop} writes no slice was filed twice`);
  }
});

test("a later pass that cuts the issue another way closes the slices it does not keep", (t) => {
  const { run, state } = fakeGitHub(board(), { stopAfter: 9 });
  assert.throws(() => fileSlices(run, given(t)));
  const stale = open(state).map(({ number }) => number);
  assert.ok(stale.length > 0);
  state.stopAfter = Infinity;
  const plan = planOf();
  plan.slices = plan.slices.map((slice) => ({ ...slice, title: `${slice.title}, again` }));
  fileSlices(run, given(t, plan));
  assertSplit(state);
  for (const number of stale) {
    const { state: closed, state_reason: reason, status } = state.issues.get(number);
    assert.deepEqual([closed, reason, status], ["closed", "not_planned", "Done"]);
  }
});

test("clearing leftovers leaves another issue's slices and every released slice alone", (t) => {
  const mark = (of) => `x\n\n<!-- pbi-slice-unreleased of=#${of} key=abc -->`;
  const { run, state } = fakeGitHub([
    ...board(),
    issueOf(12, { body: mark(10) }),
    issueOf(13, { body: mark(11) }),
    issueOf(14),
  ]);
  assert.deepEqual(clearLeftovers(run, { repository: REPO, issue: 10 }), [12]);
  assert.deepEqual(
    open(state).map(({ number }) => number),
    [13, 14],
  );
});

test("a slice also replaces what the original replaced", (t) => {
  const body = `${REQUEST}\n\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n[8]\n\`\`\``;
  const { run, state } = fakeGitHub(board({ body }));
  fileSlices(run, given(t, planOf({ context: "8,14-15" })));
  assert.deepEqual(
    open(state).map((slice) => replacedBy(slice.body, REPO)),
    [
      [8, 10],
      [8, 10],
    ].map((one) => one.toReversed()),
  );
});

test("the older issues a plan names are replaced too, even when finish is all that is left to do", (t) => {
  const plan = planOf({ replaces: [11] });
  const { run, state } = fakeGitHub(board());
  fileSlices(run, given(t, plan));
  for (const slice of open(state)) {
    assert.deepEqual(replacedBy(slice.body, REPO), [10, 11]);
    slice.body = "## Goal\n\nrewritten";
  }
  finishSlices(run, given(t));
  assert.deepEqual(
    open(state).map(({ body }) => replacedBy(body, REPO)),
    [
      [10, 11],
      [10, 11],
    ],
  );
});

test("a leftover filed behind another slice is not kept by a plan that turns the order round", (t) => {
  const independent = { whole: { none: "Neither changes the other." } };
  const { run, state } = fakeGitHub(board(), { stopAfter: 9 });
  assert.throws(() => fileSlices(run, given(t, planOf(independent))));
  state.stopAfter = Infinity;
  const plan = planOf(independent);
  const [boxes, parts] = plan.slices;
  plan.slices = [
    { ...parts, needs: [] },
    { ...boxes, needs: ["parts"] },
  ];
  fileSlices(run, given(t, plan));
  const [first, second, ...more] = open(state);
  assert.deepEqual([first.blockedBy, second.blockedBy, more], [[7], [7, first.number], []]);
});

test("an original whose supersedes record cannot be read is refused before anything is filed", (t) => {
  const body = `${REQUEST}\n\n## Implementation notes\n\n### supersedes\n\n\`\`\`json\n["o/other#5"]\n\`\`\``;
  const { run, state } = fakeGitHub(board({ body }));
  assert.throws(() => fileSlices(run, given(t, planOf({ context: "8,14-15" }))), /supersedes record cannot be read/u);
  assert.equal(state.writes, 0);
});

test("an issue that is closed, split, a parent or already being built is not split, and nothing is written", (t) => {
  const comment = {
    body: "## Split into separate issues\n\n<!-- pbi-split -->\n\n- #11 x",
    author_association: "OWNER",
  };
  const cases = [
    [{ state: "closed" }, {}, /it is closed/u],
    [{ comments: [comment] }, {}, /run finish instead/u],
    [{ children: 2 }, {}, /it has sub-issues/u],
    [{ status: "In Progress" }, {}, /its Project Status is In Progress/u],
    [{}, { branches: ["codex/10-worth"] }, /the branch codex\/10-worth holds a build of it/u],
  ];
  for (const [original, settings, why] of cases) {
    const { run, state } = fakeGitHub(board(original), settings);
    assert.throws(() => fileSlices(run, given(t)), why);
    assert.equal(state.writes, 0);
  }
});

test("a plan with a fault files nothing, and check writes nothing for a good one", (t) => {
  const bad = fakeGitHub(board());
  assert.throws(
    () => fileSlices(bad.run, given(t, planOf({ context: "" }))),
    /nothing was filed:\n- no slice takes line 8/u,
  );
  assert.equal(bad.state.writes, 0);
  const good = fakeGitHub(board());
  assert.equal(checkSlices(good.run, given(t)).ok, true);
  assert.equal(good.state.writes, 0);
});

test("a request too long to quote whole is cut to the lines each slice delivers and the context", (t) => {
  const long = Array.from({ length: 90 }, (_, index) => `- Background ${index}: ${"word ".repeat(18)}`).join("\n");
  const { run, state } = fakeGitHub(board({ body: `${REQUEST}\n${long}` }));
  fileSlices(run, given(t, planOf({ context: "8", dropped: [{ lines: "9-98", why: "It is background." }] })));
  const [boxes, parts] = open(state).map(({ body }) => body);
  assert.match(boxes, /The lines of #10 that this issue delivers, word for word:\n\n> A box should/u);
  assert.ok(!boxes.includes("> A part should") && parts.includes("> A part should"));
  assert.ok(boxes.length < 8000);
});

test("finish leaves released slices alone, repairs a lost record and says when all are closed", (t) => {
  const { run, state } = fakeGitHub(board());
  fileSlices(run, given(t));
  const writes = state.writes;
  assert.equal(finishSlices(run, given(t)).open, 2);
  assert.equal(state.writes, writes, "a second finish writes nothing");
  const [first, second] = open(state);
  first.body = "## Goal\n\nrewritten";
  finishSlices(run, given(t));
  assert.deepEqual(replacedBy(first.body, REPO), [10]);
  first.state = "closed";
  second.state = "closed";
  assert.equal(finishSlices(run, given(t)).open, 0);
});
