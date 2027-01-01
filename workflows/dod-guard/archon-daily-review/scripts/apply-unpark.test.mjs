import assert from "node:assert/strict";
import { test } from "node:test";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions } from "./apply.mjs";
import {
  commentsRoute,
  decisionsOf,
  digestOf,
  fakeRun,
  ok,
  parkComment,
  unpark,
} from "./testing/fakes.mjs";

test("an unpark lands only when its condition holds live, and a refused one writes nothing", () => {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  const decision = decisionsOf([
    unpark({ type: "merged", repository: "o/r", number: 4 }),
  ]);
  const merged = fakeRun([
    commentsRoute([parkComment]),
    ["gh api repos/o/r/pulls/4", ok({ merged: true })],
  ]);
  const done = applyDecisions({
    run: merged.fn,
    git: runGit,
    park,
    digest: digestOf(),
    decisions: decision,
  });
  assert.equal(done.applied.length, 1);
  assert.deepEqual(parked, [{ action: "unpark", repository: "o/r", issue: 9 }]);

  const open = fakeRun([
    commentsRoute([parkComment]),
    ["gh api repos/o/r/pulls/4", ok({ merged: false })],
  ]);
  const refused = applyDecisions({
    run: open.fn,
    git: runGit,
    park,
    digest: digestOf(),
    decisions: decision,
  });
  assert.match(refused.refused[0].reason, /not merged/u);
  assert.equal(parked.length, 1);

  const unreadable = fakeRun([
    commentsRoute([parkComment]),
    ["gh api repos/o/r/pulls/4", { status: 1, stdout: "", stderr: "not found" }],
  ]);
  const unknown = applyDecisions({
    run: unreadable.fn,
    git: runGit,
    park,
    digest: digestOf(),
    decisions: decision,
  });
  assert.match(unknown.refused[0].reason, /could not be read/u);
  assert.equal(parked.length, 1);

  const second = { ...parkComment, id: 2 };
  const twice = fakeRun([commentsRoute([parkComment, second])]);
  const both = applyDecisions({
    run: twice.fn,
    git: runGit,
    park,
    digest: digestOf(),
    decisions: decisionsOf([
      unpark({ type: "closed", repository: "o/r", number: 4 }),
    ]),
  });
  assert.match(both.refused[0].reason, /2 parks/u);
  assert.equal(parked.length, 1);
});
