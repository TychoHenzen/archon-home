// apply's checks of decisions.json: a wrong decision costs only itself, and
// a problem with the file as a whole writes nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { actionProblems, shapeProblems } from "./decisions.mjs";
import { applyDecisions } from "./apply.mjs";
import {
  cancel, cancellable, commentsRoute, decisionsOf, digestOf, fakeRun, ok,
  OPEN_ID, parkComment, retired, UNDASHED, unpark,
} from "./testing/fakes.mjs";

const filing = (extra) => ({
  kind: "file",
  repository: "o/pack",
  key: "k-1",
  title: "t",
  idea: "i",
  context: "c",
  reason: "r",
  ...extra,
});
// Applies file decisions with a gh that lists no earlier issue on o/pack and
// a filer that files each one as #41.
function fileAll(actions) {
  const gh = fakeRun([["gh issue list --repo o/pack", ok([])]]);
  const filed = [];
  const file = (_run, { title }) => {
    filed.push(title);
    return 41;
  };
  const result = applyDecisions({
    run: gh.fn,
    git: runGit,
    file,
    digest: digestOf({ open: [retired(OPEN_ID)] }),
    decisions: decisionsOf(actions),
  });
  assert.deepEqual(result.failed, []);
  return { ...result, filed };
}
const reasons = ({ refused }) => refused.map(({ reason }) => reason);
const KEY_SHAPE = "key must be 3 to 81 lowercase letters, digits and hyphens";

test(
  "a decision that fails a check is refused with its reason, whatever the" +
    " check, and a sound one is still made",
  () => {
    const unlisted = "22222222-2222-4222-8222-222222222222";
    const elsewhere = unpark({ type: "merged", repository: "o/r", number: 4 });
    const result = fileAll([
      { kind: "answer", reason: "r" },
      { ...elsewhere, issue: 10 },
      unpark({ type: "later" }),
      unpark({ type: "answered" }),
      unpark({ type: "transient", run: unlisted }),
      cancel(unlisted),
      { ...cancel(OPEN_ID), reason: " " },
      filing({ key: "k-elsewhere", repository: "x/y" }),
      filing({ key: "K!" }),
      filing({ key: "k-untitled", title: "" }),
      filing({ key: "k-no-idea", idea: "" }),
      filing({ key: "k-asks", questions: "q" }),
      filing(),
      filing({ title: "again" }),
    ]);
    assert.deepEqual(reasons(result), [
      "kind must be one of unpark, abandon, file",
      "no park in the digest matches o/r#10 comment 1",
      "when.type must be one of merged, closed, answered, transient",
      "when answered needs comment",
      "when transient needs run, a failed run in the digest on the same issue",
      `run ${unlisted} is not a failed run in the digest`,
      "reason is empty",
      "x/y is not a repository this run may file on",
      KEY_SHAPE,
      "title must be 1 to 200 characters",
      "idea and context must be filled",
      "questions must be a list of strings",
      "key k-1 is used by an earlier file action",
    ]);
    assert.deepEqual(
      result.applied.map(({ key, issue }) => [key, issue]),
      [["k-1", 41]],
    );
  },
);

test("a file decision without a text key is refused and files nothing", () => {
  const keyless = filing();
  delete keyless.key;
  const result = fileAll([keyless, filing({ key: null }), { ...keyless }]);
  assert.deepEqual(reasons(result), [KEY_SHAPE, KEY_SHAPE, KEY_SHAPE]);
  assert.deepEqual(result.applied, []);
  assert.deepEqual(result.filed, []);
});

test("a refused file decision leaves its key to a later sound one", () => {
  const result = fileAll([filing({ repository: "x/y" }), filing()]);
  assert.deepEqual(reasons(result), [
    "x/y is not a repository this run may file on",
  ]);
  assert.deepEqual(
    result.applied.map(({ key, issue }) => [key, issue]),
    [["k-1", 41]],
  );
});

test(
  "a decision live state no longer supports is refused while the rest are" +
    " made",
  () => {
    const park = () => ({ ok: true, problem: null });
    const archon = cancellable([UNDASHED]);
    const open = ok({ merged: false });
    const gh = fakeRun([
      commentsRoute([parkComment]),
      ["gh api repos/o/r/pulls/4", open],
    ]);
    const both = (command, args) =>
      (command === "gh" ? gh : archon).fn(command, args);
    const merged = unpark({ type: "merged", repository: "o/r", number: 4 });
    const result = applyDecisions({
      run: both,
      git: runGit,
      park,
      digest: digestOf({ open: [retired(UNDASHED)] }),
      decisions: decisionsOf([merged, cancel(UNDASHED)]),
    });
    assert.deepEqual(
      result.refused.map(({ kind, reason }) => [kind, reason]),
      [["unpark", "o/r#4 is not merged"]],
    );
    assert.deepEqual(
      result.applied.map(({ kind, run: id }) => [kind, id]),
      [["abandon", UNDASHED]],
    );
  },
);

const AREA =
  "findings[0]: area must be one of trigger, workflow, failure, park, other";
const finding = (extra) => ({
  area: "trigger",
  subject: "b",
  finding: "f",
  recommendation: "r",
  ...extra,
});

test(
  "a problem with the file as a whole writes nothing, whatever its" +
    " decisions",
  () => {
    const archon = cancellable([UNDASHED]);
    const digest = digestOf({ open: [retired(UNDASHED)] });
    const sound = [cancel(UNDASHED)];
    const misreadAs = (extra) => decisionsOf(sound, extra);
    const misread = [
      [null, "decisions.json is not an object"],
      [misreadAs({ actions: {} }), "actions must be a list"],
      [misreadAs({ summary: "" }), "summary is empty"],
      [
        misreadAs({ findings: [finding({ finding: "" })] }),
        "findings[0]: finding must be filled",
      ],
      [misreadAs({ findings: [finding({ area: "mood" })] }), AREA],
      [misreadAs({ owner: "none" }), "owner must be a list"],
    ];
    for (const [decisions, problem] of misread) {
      assert.deepEqual(shapeProblems(digest, decisions), [problem]);
      const apply = () =>
        applyDecisions({ run: archon.fn, git: runGit, digest, decisions });
      assert.throws(apply, { message: `nothing was written: ${problem}` });
    }
    assert.deepEqual(archon.calls, []);
  },
);

test("a question for the owner must name one of the digest's parks", () => {
  const ask = (issue) => ({
    repository: "o/r",
    issue,
    question: "q",
    recommended: "a",
    why: "w",
  });
  const owner = [ask(9), ask(10), { ...ask(9), issue: "9" }];
  const asked = shapeProblems(digestOf(), decisionsOf([], { owner }));
  assert.deepEqual(asked, [
    "owner[1]: repository and issue must name one of the digest's parks",
    "owner[2]: repository and issue must name one of the digest's parks",
  ]);
});

test("incomplete coverage refuses actions that need the unread evidence", () => {
  const digest = digestOf({
    window: { complete: false },
    openRead: { complete: false },
    parkRead: { complete: false },
    parks: [{ repository: "o/r", issue: 9, comment: 1 }],
    open: [retired(OPEN_ID)],
  });

  assert.match(actionProblems(filing(), digest, new Set())[0], /run-window coverage is incomplete/u);
  assert.match(actionProblems(unpark({ type: "answered", comment: 1 }), digest, new Set())[0], /park coverage is incomplete/u);
  assert.match(actionProblems(cancel(OPEN_ID), digest, new Set())[0], /open-run coverage is incomplete/u);
  assert.match(shapeProblems(digest, decisionsOf([], { owner: [{
    repository: "o/r", issue: 9, question: "q", recommended: "a", why: "w",
  }] }))[0], /park coverage is incomplete/u);
});
