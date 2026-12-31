import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { pickQueue } from "./pick-queue.mjs";
import { classify } from "./queue.mjs";
import { decider, fire, sweptAfter } from "./testing/idle-fire.mjs";
import { github, HOUR, MORNING, PREFLIGHT_READS } from "./testing/idle-github.mjs";
import { finished, parked, REPO, snapshotOf } from "./testing/idle-rows.mjs";
import { MAX_AGE_MS, PROBE_QUERY, probe, readStored, storeDir } from "./unchanged.mjs";

const QUEUES = ["refine", "build", "merge"];

test("an idle fire of each queue makes as many GitHub reads on a Project of 25 issues as on one of 100, and at most 10", (t) => {
  for (const queue of QUEUES) {
    const reads = new Map();
    for (const size of [25, 100]) {
      const hub = github(parked(size));
      const store = scratch(t, "pbi-store-");
      assert.equal(fire(t, queue, hub, store).picked.state, "idle");
      const whole = hub.calls.splice(0).length;
      hub.state.now += 30 * 60 * 1000;
      const { dir, picked } = fire(t, queue, hub, store);
      assert.equal(picked.state, "idle");
      if (queue === "build") {
        const swept = sweptAfter(hub, dir);
        assert.equal(swept.waiting.length, size / 25, "every wait is swept");
        assert.equal(swept.stuck.length, size / 25, "every hold is swept");
      }
      reads.set(size, { whole, idle: PREFLIGHT_READS + hub.calls.length });
    }
    assert.ok(reads.get(100).whole > reads.get(25).whole, `${queue}: a read of the whole Project grows with it`);
    assert.equal(reads.get(25).idle, reads.get(100).idle, `${queue}: an idle fire reads as much on 25 issues as on 100`);
    assert.ok(reads.get(100).idle <= 10, `${queue}: an idle fire made ${reads.get(100).idle} GitHub reads`);
  }
});

test("an idle fire that GitHub shows no change for hands the saved snapshot to the build queue's sweep", (t) => {
  const hub = github(finished(3));
  const store = scratch(t, "pbi-store-");
  fire(t, "build", hub, store);
  const { dir, picked } = fire(t, "build", hub, store);

  assert.equal(hub.taken.length, 1);
  assert.equal(picked.unchangedSince, new Date(MORNING).toISOString());
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "annotated.json"), "utf8")), snapshotOf(finished(3)));
});

test("a fire that has work still sees current GitHub state before it acts", (t) => {
  const backlog = { number: 50, status: "Backlog", state: "open" };
  const hub = github([...finished(3), backlog]);
  const store = scratch(t, "pbi-store-");
  assert.equal(fire(t, "refine", hub, store).picked.issue, 50);

  // The saved snapshot still shows #50 waiting, and the change query reads
  // as before, but GitHub has it closed: the fire reads the Project again
  // and acts on what it finds there.
  hub.state.issues = [...finished(3), { number: 50, status: "Done", state: "closed" }];
  const { picked } = fire(t, "refine", hub, store);

  assert.equal(hub.taken.length, 2);
  assert.equal(picked.state, "idle");
});

test("a fire GitHub changed under reads the whole Project and saves it for the next fire", (t) => {
  const hub = github(finished(3));
  const store = scratch(t, "pbi-store-");
  fire(t, "refine", hub, store);
  hub.state.issues = [...finished(3), { number: 51, status: "Backlog", state: "open" }];
  hub.state.changed = "2026-12-10T11:00:00Z";

  assert.equal(fire(t, "refine", hub, store).picked.issue, 51);
  assert.equal(hub.taken.length, 2);
  assert.equal(readStored(store, REPO).snapshot.issues.length, 4);
});

// "A saved snapshot's age alone no longer triggers a whole read" (#168): at MAX_AGE_MS the fire reads the
// active issues again (idle-fire.test.mjs), which in a Project of Done issues is none.
test("a saved snapshot is read again in full on the next date and when the change query fails, not for its age", (t) => {
  const hub = github(finished(3));
  const store = scratch(t, "pbi-store-");
  // The classifier reads the local date, so these are local times.
  const evening = new Date(2026, 11, 10, 20, 0);
  hub.state.now = evening.getTime();
  fire(t, "build", hub, store);
  hub.state.now += MAX_AGE_MS - 60_000;
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 1, "less than two hours on");
  hub.state.now += 60_000;
  const aged = fire(t, "build", hub, store).picked;
  assert.equal(hub.taken.length, 1, "two hours on");
  assert.equal(aged.unchangedSince, evening.toISOString());

  hub.state.now = new Date(2026, 11, 10, 23, 30).getTime();
  hub.state.changed = "2026-12-10T22:29:00Z";
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 1, "a change no active issue shows, 3.5 hours on");
  hub.state.now += HOUR / 2 + 10 * 60_000;
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 2, "40 minutes on, past midnight");

  const failing = {
    ...hub.seams,
    store,
    gh: () => {
      throw new Error("HTTP 502");
    },
  };
  pickQueue({ queue: "build", repository: REPO, dir: scratch(t, "pbi-fire-"), decide: decider("build") }, failing);
  assert.equal(hub.taken.length, 3, "after a failed change query");
});

test("the closure rules still read the comments, blockers and sub-issues they need", (t) => {
  // The saved snapshot is the whole closure snapshot: a fire that decides
  // from it classifies every comment, blocker and sub-issue it holds.
  const parked = { number: 60, status: "Todo", state: "open", issue: { comments: [{ id: 1, body: "x" }], blockedBy: [{ repository: REPO, number: 1, state: "open" }], children: [{ repository: REPO, number: 2 }] } };
  const hub = github([...finished(2), parked]);
  const store = scratch(t, "pbi-store-");
  fire(t, "build", hub, store);
  const saved = readStored(store, REPO).snapshot;
  assert.deepEqual(saved, snapshotOf([...finished(2), parked]));
  assert.deepEqual(classify(saved, { repository: REPO }), classify(snapshotOf([...finished(2), parked]), { repository: REPO }));

  // The merge queue alone applies the closure plan, so while the saved
  // snapshot holds closes to apply it reads the whole Project and applies
  // them; the other queues still decide from the saved one.
  // A new Todo root is a change that could give a queue work, so this fire reads the whole Project.
  hub.state.pending = 2;
  hub.state.issues = [...hub.state.issues, { number: 61, status: "Todo", state: "open" }];
  fire(t, "build", hub, store);
  hub.state.pending = 0;
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 2);
  fire(t, "merge", hub, store);
  assert.equal(hub.taken.length, 3);
  assert.equal(hub.taken.at(-1).apply, true);
});

test("a fire whose budget is below the reserve, or whose read fails once it is, ends as a skipped tick that gives the reset time", (t) => {
  const skipped = (reason) => ({ state: "busy", issue: null, reason });
  const hub = github(finished(3));
  const store = scratch(t, "pbi-store-");
  hub.state.remaining = 12;
  const short = unlessShort(() => fire(t, "refine", hub, store).picked, skipped);
  assert.equal(short.state, "busy");
  assert.match(short.reason, /^GitHub's API budget is low .*until 15:00 UTC/u);
  assert.deepEqual(hub.calls, ["api rate_limit"]);

  hub.state.remaining = 4000;
  const draining = {
    ...hub.seams,
    store,
    take: () => {
      hub.state.remaining = 0;
      throw new Error("gh: API rate limit exceeded for user ID 5695582 (HTTP 403)");
    },
  };
  const failed = unlessShort(() => pickQueue({ queue: "merge", repository: REPO, dir: scratch(t, "pbi-fire-"), decide: decider("merge") }, draining), skipped);
  assert.equal(failed.state, "busy");
  assert.match(failed.reason, /has 0 of 5000 left until 15:00 UTC/u);
});

test("with the saved snapshots turned off every fire reads the whole Project and asks GitHub nothing more", (t) => {
  const hub = github(finished(3));
  fire(t, "build", hub, "");
  fire(t, "build", hub, "");
  assert.equal(hub.taken.length, 2);
  assert.equal(hub.calls.filter((call) => call.includes(PROBE_QUERY)).length, 0);
  assert.equal(storeDir({ PBI_SNAPSHOT_CACHE: "off" }), "");
  assert.equal(storeDir({ PBI_SNAPSHOT_CACHE: "D:/s" }), "D:/s");
  assert.equal(storeDir({ LOCALAPPDATA: "C:/l" }), join("C:/l", "archon-pbi", "snapshots"));
});

test("the change query reads equal only while nothing it shows has changed", () => {
  const answer = (projectUpdate) => ({
    data: {
      repository: {
        pushedAt: "2026-12-10T13:48:33Z",
        refs: { totalCount: 4 },
        issues: { totalCount: 109, nodes: [{ number: 139, updatedAt: "2026-12-10T13:58:06Z" }] },
        pullRequests: { totalCount: 56, nodes: [{ number: 170, updatedAt: "2026-12-10T13:43:50Z" }] },
        projectsV2: { totalCount: 1, nodes: [{ number: 15, updatedAt: projectUpdate, items: { totalCount: 104 } }] },
      },
    },
  });
  const asked = [];
  const read = (projectUpdate) =>
    probe("TychoHenzen/write-off", {
      gh: (args) => {
        asked.push(args);
        return JSON.stringify(answer(projectUpdate));
      },
    });

  assert.deepEqual(read("2026-12-10T13:48:41Z"), read("2026-12-10T13:48:41Z"));
  assert.notDeepEqual(read("2026-12-10T13:48:41Z").fingerprint, read("2026-12-10T14:02:00Z").fingerprint);
  assert.deepEqual(asked[0].slice(-4), ["-f", "owner=TychoHenzen", "-f", "name=write-off"]);
  assert.throws(() => probe(REPO, { gh: () => '{"data":{"repository":null}}' }), /without the repository/u);
});

test("the watch reads the open pull requests and active items sorted, and reads a list GitHub cut as none", () => {
  const issue = (number, status, extra = {}) => ({
    status: { name: status },
    content: { __typename: "Issue", number, state: "OPEN", updatedAt: "2026-12-10T13:00:00Z", ...extra },
  });
  const project = (active, number = 3) => ({ number, updatedAt: "x", items: { totalCount: 9 }, active });
  const read = (active, openPulls, projectsV2 = { totalCount: 1, nodes: [project(active)] }) => {
    const repository = { projectsV2, openPulls };
    return probe(REPO, { gh: () => JSON.stringify({ data: { repository } }) }).watch;
  };
  const pull = (number) => ({ number, headRefName: `codex/${number}-x`, isCrossRepository: false });
  const draft = { status: { name: "Todo" }, content: { __typename: "DraftIssue" } };

  const listed = { totalCount: 3, nodes: [issue(8, "Todo"), draft, issue(2, "Backlog")] };
  const watch = read(listed, { totalCount: 2, nodes: [pull(5), pull(4)] });
  assert.deepEqual(watch.items.map(({ number, status }) => [number, status]), [[2, "Backlog"], [8, "Todo"]]);
  assert.deepEqual(watch.pulls.map(({ number }) => number), [4, 5]);
  assert.equal(watch.items[1].comments, null, "an issue's counts are null when the query did not answer them");

  const cut = read({ totalCount: 101, nodes: [issue(1, "Todo")] }, { totalCount: 101, nodes: [pull(1)] });
  assert.deepEqual([cut.items, cut.pulls], [null, null]);

  const truncatedProjects = {
    totalCount: 11,
    nodes: Array.from({ length: 10 }, (_, index) => project(listed, index + 1)),
  };
  const cutProjects = read(listed, { totalCount: 0, nodes: [] }, truncatedProjects);
  assert.equal(cutProjects.items, null);
});
