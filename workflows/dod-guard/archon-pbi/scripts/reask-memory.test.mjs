// The build queue's sweep after a pick that skipped its tick for low memory
// skips the tick too and reads nothing (#138, E1); after any other pick it
// goes on, as before.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BudgetShort, LOW_BUDGET, shortfall } from "../../archon-shared/scripts/gh-budget.mjs";
import { LOW_MEMORY, memoryShortfall, RESERVE_MB } from "../../archon-shared/scripts/memory.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { reaskOf } from "./reask-tick.mjs";
import { REPO } from "./testing/fake-project.mjs";
import { never, writePick } from "./testing/slow-github.mjs";

const workflow = "pbi-build-queue";
const lists = { asked: [], unparked: [], released: [], retried: [], stuck: [], waiting: [], problems: [], later: [] };

// The reask options of a tick whose pick wrote `picked` to pick.json. The
// pick saved no snapshot, as one that skipped before any read saves none.
function tick(t, picked) {
  const dir = scratch(t, "pbi-sweep-memory-");
  const chosen = writePick(dir, { queue: "build", ...picked });
  const options = { workflow, repository: REPO, dir: join(dir, "reask"), picked: join(dir, "annotated.json"), chosen };
  return { dir, options };
}

// What the pick of a machine with `headroom` MB left writes (pick-choice.mjs choose).
function pickAt(headroom) {
  const reason = memoryShortfall(headroom);
  return { state: "busy", issue: null, reason };
}

test("E1: after a low-memory pick the sweep skips, reading nothing", (t) => {
  const picked = pickAt(RESERVE_MB - 1);
  assert.ok(picked.reason.startsWith(LOW_MEMORY), picked.reason);
  const { options } = tick(t, picked);
  const unread = { busy: never("Archon's live runs"), take: never("Project") };

  const report = reaskOf(options, unread);
  const skips = "the sweep skips this tick too, rather than read the Project";
  assert.deepEqual(report, { ...lists, skipped: `${picked.reason}; ${skips}` });
  assert.ok(report.skipped.startsWith("This machine is low on memory"), report.skipped);
});

test("Keeps: after a pick with enough memory the sweep goes on to its reads", (t) => {
  const reason = "no root waits for the build queue";
  const picks = [
    { state: "idle", issue: null, reason },
    { state: "picked", issue: 7, reason: "Todo" },
    { state: "busy", issue: null, reason: `${workflow} is already running (abc)` },
  ];
  for (const picked of picks) {
    const { options } = tick(t, picked);
    // The sweep got past the memory check when it asks Archon for live runs.
    const busy = () => "another run is live";
    const report = reaskOf(options, { busy, take: never("Project") });
    assert.deepEqual(report, { ...lists, skipped: "another run is live" }, picked.state);
  }
});

test("Keeps: the sweep takes its own snapshot when the pick saved none, and a short budget is its skip", (t) => {
  const core = { remaining: 12, limit: 5000, reset: 1765320000 };
  const graphql = { remaining: 4000, limit: 5000, reset: 0 };
  const reason = shortfall({ core, graphql });
  assert.ok(reason.startsWith(LOW_BUDGET), reason);
  const { options } = tick(t, { state: "busy", issue: null, reason });
  const calls = [];
  const take = (args) => {
    calls.push(args);
    throw new BudgetShort(reason);
  };

  const report = reaskOf(options, { busy: () => "", take });
  assert.deepEqual(report, { ...lists, skipped: reason });
  assert.equal(calls.length, 1, "the sweep took a snapshot of its own once");
});

test("Keeps: the next tick asks about memory again", (t) => {
  const low = pickAt(RESERVE_MB - 1);
  const { dir, options } = tick(t, low);
  const unread = { busy: never("Archon's live runs"), take: never("Project") };
  assert.match(reaskOf(options, unread).skipped, /^This machine is low on memory/u);

  // The next tick's pick finds enough and rewrites pick.json, so its sweep
  // does not remember the last tick's skip.
  const enough = { queue: "build", state: "idle", issue: null, reason: "no root waits for the build queue" };
  writePick(dir, enough);
  const report = reaskOf(options, { busy: () => "another run is live", take: never("Project") });
  assert.equal(report.skipped, "another run is live");
});
