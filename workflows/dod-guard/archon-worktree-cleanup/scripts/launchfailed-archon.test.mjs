// The two questions the launch-failed pass asks Archon, and the lock it
// accepts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keepReason, runGit } from "./cleanup.mjs";
import { registeredRepos, runOf } from "./launchfailed-archon.mjs";
import { SETUP_LOCK } from "./launchfailed-settle.mjs";
import {
  failed,
  fakeArchon,
  left,
  record,
  remoteProject,
} from "./testing/launchfailed.mjs";

const REPO = "C:\\Development\\Projects\\game";

test("repo projects are listed, and a run is found by its short id", () => {
  const { archon, calls } = fakeArchon({ [REPO]: failed("f7e3d957") });

  assert.deepEqual(registeredRepos(archon), [REPO]);
  assert.deepEqual(runOf(archon, "f7e3d957", REPO), {
    id: record("f7e3d957", "failed").id,
    status: "failed",
    workflow: "pbi-refine-queue",
  });
  assert.equal(calls.at(-1), `workflow get f7e3d957 --json --cwd ${REPO}`);
  assert.deepEqual(runOf(archon, "00000000", REPO), { none: true });
});

test("a record of a run with other digits is not this run", () => {
  const stdout = JSON.stringify(record("deadbeef", "failed"));
  const wrong = () => ({ status: 0, stdout, stderr: "" });

  const { unknown } = runOf(wrong, "f7e3d957", REPO);

  assert.match(unknown, /no run that starts with f7e3d957/u);
});

test("a locked worktree stays unless the caller accepts the lock", (t) => {
  const p = remoteProject(t);
  const wt = left(p, "12121212");
  const allows = (lockAllowed) => keepReason(runGit, wt, { lockAllowed });
  assert.equal(keepReason(runGit, wt), "the worktree is locked");
  assert.equal(allows((note) => SETUP_LOCK.test(note)), null);
  const other = (note) => note === "another note";
  assert.equal(allows(other), "the worktree is locked");
});
