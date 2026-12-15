// The build queue's sweep after a pick that ran out of time skips its tick
// and reads nothing (#89, E2); after any other pick it goes on.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { lateSweep, reaskOf } from "./reask-tick.mjs";
import { REPO } from "./testing/fake-project.mjs";
import * as slow from "./testing/slow-github.mjs";

const { github, lateReason, never, pickOf, writePick } = slow;

test("E2: after a late pick the sweep skips, reading nothing", (t) => {
  const dir = scratch(t, "pbi-late-sweep-");
  const deadline = Date.now() + 500;
  const { reads } = github({ slow: ["snapshot"] });
  const late = pickOf("build", dir, { reads, deadline });
  const chosen = writePick(dir, { queue: "build", ...late });
  const picked = join(dir, "annotated.json");
  const workflow = "pbi-build-queue";
  const reask = join(dir, "reask");
  const options = { workflow, repository: REPO, dir: reask, picked, chosen };
  const unread = { busy: never("Archon's live runs"), take: never("Project") };

  const report = reaskOf(options, unread);
  const skips = "the sweep skips this tick too, rather than read the Project";
  const skipped = `${lateReason(deadline)}; ${skips} on a machine this slow`;
  const none = { asked: [], unparked: [], released: [], retried: [] };
  const lists = { stuck: [], waiting: [], problems: [], later: [] };
  assert.deepEqual(report, { ...none, ...lists, skipped });
});

test("Keeps: the sweep after a pick in time goes on to its snapshot", (t) => {
  const dir = scratch(t, "pbi-sweep-on-");
  const chosen = join(dir, "pick.json");
  const failed = "a pick that failed wrote no pick.json";
  assert.equal(lateSweep(chosen), "", failed);
  assert.equal(lateSweep(undefined), "");
  const reason = "no root waits for the build queue";
  for (const state of ["idle", "picked", "busy"]) {
    writePick(dir, { queue: "build", state, issue: null, reason });
    assert.equal(lateSweep(chosen), "");
  }
});

test("after a pick that lost its connection the sweep skips", (t) => {
  const dir = scratch(t, "pbi-offline-sweep-");
  const reason = "The connection to GitHub was lost";
  const chosen = writePick(dir, { queue: "build", state: "busy", issue: null, reason, offline: true });
  assert.equal(lateSweep(chosen), reason);
});
