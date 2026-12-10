// Decisions that name a failed run: a cancel, and a release of a park on the
// run that caused it. The digest's own lists say which runs are known,
// whatever their ids look like.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions } from "./review.mjs";
import {
  cancel,
  cancellable,
  commentsRoute,
  decisionsOf,
  digestOf,
  fakeRun,
  OPEN_ID,
  parkComment,
  retired,
  UNDASHED,
  UNDASHED_TOO,
  unpark,
} from "./testing/fakes.mjs";

const parker = () => {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  return { parked, park };
};

test(
  "E1: a cancel of a listed failed run with a 32-character id is applied",
  () => {
    const archon = cancellable([UNDASHED]);
    const result = applyDecisions({
      run: archon.fn,
      git: runGit,
      digest: digestOf({ open: [retired(UNDASHED)] }),
      decisions: decisionsOf([cancel(UNDASHED)]),
    });
    assert.deepEqual(
      result.applied.map(({ kind, run: id }) => [kind, id]),
      [["abandon", UNDASHED]],
    );
    assert.deepEqual(result.refused, []);
    const abandon = `archon workflow abandon ${UNDASHED} --json`;
    assert.ok(archon.calls.includes(abandon));
  },
);

test(
  "E2: a transient release on a listed failed run with a 32-character id" +
    " on the same issue passes the check",
  () => {
    const { parked, park } = parker();
    const failed = {
      id: UNDASHED_TOO,
      workflow: "codex-migrate",
      project: "o/r",
      issue: 9,
      startedAt: "2026-11-19T00:00:00.000Z",
      node: "migrate",
      error: "request failed: read ECONNRESET",
    };
    const release = unpark({ type: "transient", run: UNDASHED_TOO });
    const result = applyDecisions({
      run: fakeRun([commentsRoute([parkComment])]).fn,
      git: runGit,
      park,
      digest: digestOf({ open: [failed] }),
      decisions: decisionsOf([release]),
    });
    assert.deepEqual(result.refused, []);
    assert.equal(result.applied.length, 1);
    const released = { action: "unpark", repository: "o/r", issue: 9 };
    assert.deepEqual(parked, [released]);
  },
);

test(
  "E3: a wrong decision is refused with its reason, and the other" +
    " decisions in the file are made",
  () => {
    const unknown = "0123456789abcdef0123456789abcdef";
    const archon = cancellable([UNDASHED, UNDASHED_TOO]);
    const result = applyDecisions({
      run: archon.fn,
      git: runGit,
      digest: digestOf({ open: [retired(UNDASHED), retired(UNDASHED_TOO)] }),
      decisions: decisionsOf([
        cancel(UNDASHED),
        cancel(unknown),
        cancel(UNDASHED_TOO),
      ]),
    });
    assert.deepEqual(
      result.applied.map(({ run: id }) => id),
      [UNDASHED, UNDASHED_TOO],
    );
    const reason = `run ${unknown} is not a failed run in the digest`;
    const refused = { kind: "abandon", run: unknown, reason };
    assert.deepEqual(result.refused, [refused]);
    assert.ok(!archon.calls.some((call) => call.includes(unknown)));
  },
);

const DROP =
  "Provider plugin claude protocol failed (invalid_message): " +
  "provider stream ended before settled";
const failure = (extra) => ({
  id: OPEN_ID,
  workflow: "pbi-refine-queue",
  project: "o/r",
  issue: 9,
  startedAt: "2026-11-19T00:00:00.000Z",
  node: "steps.root__refine",
  error: DROP,
  ...extra,
});
// Why apply refused a transient release of o/r#9 on the run failure(extra)
// describes, or "" when it released the park.
function transient(extra) {
  const { parked, park } = parker();
  const result = applyDecisions({
    run: fakeRun([commentsRoute([parkComment])]).fn,
    git: runGit,
    park,
    digest: digestOf({ failures: [failure(extra)] }),
    decisions: decisionsOf([unpark({ type: "transient", run: OPEN_ID })]),
  });
  assert.deepEqual(result.failed, []);
  assert.equal(parked.length, result.applied.length);
  return result.refused[0]?.reason ?? "";
}

test(
  "a transient unpark needs a failed run on the same issue that the" +
    " provider or network dropped",
  () => {
    assert.equal(transient({}), "");
    const later = { startedAt: "2026-11-21T00:00:00.000Z" };
    assert.match(transient(later), /park came before/u);
    const real = "fatal: pathspec 'a.cs.uid' did not match any files";
    assert.match(transient({ error: real }), /provider or network/u);
    assert.match(transient({ issue: 10 }), /same issue/u);
  },
);

test(
  "a transient unpark is refused on a run that failed on the same number" +
    " in another repository",
  () => {
    assert.match(transient({ project: "x/other" }), /same issue/u);
    assert.match(transient({ project: null }), /same issue/u);
  },
);
