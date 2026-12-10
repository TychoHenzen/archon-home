import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { pickFrom } from "./pbi.mjs";
import { classify, pickQueue, snapshotCost } from "./queue.mjs";
import { MAX_AGE_MS, PROBE_QUERY, probe, readStored, storeDir } from "./unchanged.mjs";

const REPO = "o/r";
const QUEUES = ["refine", "build", "merge"];
const HOUR = 3600 * 1000;
// 15:00 UTC on 2026-12-06, when the budget refills.
const RESET = Date.UTC(2026, 11, 6, 15) / 1000;

const item = (number, status) => ({
  id: `I${number}`,
  contentType: "Issue",
  repository: REPO,
  content: { number, repository: REPO },
  fields: [
    { name: "Status", value: status },
    { name: "Parent issue", value: null },
    { name: "Linked pull requests", value: [] },
  ],
});
const issue = (number, state, extra = {}) => ({
  number,
  repository: REPO,
  state,
  state_reason: state === "closed" ? "not_planned" : null,
  title: `issue ${number}`,
  body: "",
  parent: null,
  children: [],
  blockedBy: [],
  comments: [],
  ...extra,
});

// A Project on which no queue has work: every issue closed and Done.
const finished = (size) => Array.from({ length: size }, (_, index) => ({ number: index + 1, status: "Done", state: "closed" }));

function snapshotOf(issues) {
  return {
    repository: REPO,
    defaultBranch: "main",
    items: issues.map(({ number, status }) => item(number, status)),
    issues: issues.map(({ number, state, ...extra }) => issue(number, state, extra.issue)),
    pullRequests: [],
    branches: [],
    epics: [],
  };
}

const budget = (remaining) => ({
  core: { remaining, limit: 5000, reset: RESET },
  graphql: { remaining: 5000, limit: 5000, reset: RESET },
});

// A stubbed GitHub that records every call the pick makes. `state.issues` is
// the Project as GitHub has it, and the change query answers from `state`.
// The whole snapshot reads as dod-guard's closure snapshot does: a page of
// Project items per 100, each issue's sub-issues, comments and blockers, the
// open pull requests and branches, and the epic search.
function github(issues) {
  const calls = [];
  const state = { issues, changed: "2026-12-10T10:00:00Z", pending: 0, remaining: 4000, now: Date.parse("2026-12-10T12:00:00Z") };
  const gh = (args) => {
    calls.push(args.join(" "));
    if (args.includes(`query=${PROBE_QUERY}`)) {
      const count = state.issues.length;
      return JSON.stringify({
        data: {
          repository: {
            pushedAt: "2026-12-10T09:00:00Z",
            refs: { totalCount: 1 },
            issues: { totalCount: count, nodes: [{ number: count, updatedAt: state.changed }] },
            pullRequests: { totalCount: 0, nodes: [] },
            projectsV2: { totalCount: 1, nodes: [{ number: 1, updatedAt: state.changed, items: { totalCount: count } }] },
          },
        },
      });
    }
    return "[]";
  };
  const taken = [];
  const take = (options) => {
    taken.push(options);
    for (let page = 0; page <= Math.floor(state.issues.length / 100); page += 1) {
      gh(["api", `users/o/projectsV2/1/items?page=${page}`]);
    }
    for (const { number } of state.issues) {
      for (const read of ["sub_issues", "comments", "dependencies/blocked_by"]) {
        gh(["api", `repos/${REPO}/issues/${number}/${read}`]);
      }
    }
    gh(["api", `repos/${REPO}/pulls?state=open`]);
    gh(["api", `repos/${REPO}/branches`]);
    gh(["search", "issues", "--label", "Effort 13"]);
    const read = snapshotOf(state.issues);
    writeFileSync(join(options.dir, "annotated.json"), JSON.stringify(read));
    return { read, pending: state.pending };
  };
  const limits = () => {
    calls.push("api rate_limit");
    return budget(state.remaining);
  };
  const readPulls = (branch) => {
    gh(["api", "graphql", `branch=${branch}`]);
    return [];
  };
  return { calls, state, taken, seams: { gh, take, limits, readPulls, now: () => state.now } };
}

const decider = (queue) => (read) =>
  pickFrom(queue, {
    ...read,
    held: new Map(),
    preview: false,
    todoLimit: queue === "refine" ? 8 : null,
    mergeLimit: queue === "build" ? 3 : null,
  });

// One fire's pick of `queue`, with the repository's snapshots saved in `store`.
function fire(t, queue, hub, store) {
  const dir = scratch(t, "pbi-fire-");
  return { dir, picked: pickQueue({ queue, repository: REPO, dir, decide: decider(queue) }, { ...hub.seams, store }) };
}

test("an idle fire of each queue makes as many GitHub reads on a Project of 25 issues as on one of 100, and at most 10", (t) => {
  for (const queue of QUEUES) {
    const reads = new Map();
    for (const size of [25, 100]) {
      const hub = github(finished(size));
      const store = scratch(t, "pbi-store-");
      assert.equal(fire(t, queue, hub, store).picked.state, "idle");
      const whole = hub.calls.splice(0).length;
      hub.state.now += 30 * 60 * 1000;
      assert.equal(fire(t, queue, hub, store).picked.state, "idle");
      reads.set(size, { whole, idle: hub.calls.length });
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
  assert.equal(picked.unchangedSince, "2026-12-10T12:00:00.000Z");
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

test("a saved snapshot is read again in full once it is MAX_AGE_MS old, on the next date, or when the change query fails", (t) => {
  const hub = github(finished(3));
  const store = scratch(t, "pbi-store-");
  // The classifier reads the local date, so these are local times.
  hub.state.now = new Date(2026, 11, 10, 20, 0).getTime();
  fire(t, "build", hub, store);
  hub.state.now += MAX_AGE_MS - 60_000;
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 1, "less than two hours on");
  hub.state.now += 60_000;
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 2, "two hours on");

  hub.state.now = new Date(2026, 11, 10, 23, 30).getTime();
  hub.state.changed = "2026-12-10T22:29:00Z";
  fire(t, "build", hub, store);
  hub.state.now += HOUR / 2 + 10 * 60_000;
  fire(t, "build", hub, store);
  assert.equal(hub.taken.length, 4, "40 minutes on, past midnight");

  const failing = {
    ...hub.seams,
    store,
    gh: () => {
      throw new Error("HTTP 502");
    },
  };
  pickQueue({ queue: "build", repository: REPO, dir: scratch(t, "pbi-fire-"), decide: decider("build") }, failing);
  assert.equal(hub.taken.length, 5, "after a failed change query");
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
  hub.state.pending = 2;
  hub.state.changed = "2026-12-10T11:00:00Z";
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
  assert.notDeepEqual(read("2026-12-10T13:48:41Z"), read("2026-12-10T14:02:00Z"));
  assert.deepEqual(asked[0].slice(-4), ["-f", "owner=TychoHenzen", "-f", "name=write-off"]);
  assert.throws(() => probe(REPO, { gh: () => '{"data":{"repository":null}}' }), /without the repository/u);
});

test("a closure snapshot's report says what GitHub charged for its reads", () => {
  const report = JSON.stringify({ output: "snapshot.json", items: 104, requests: { charged: 3, notModified: 209, passedThrough: 1 } });
  assert.deepEqual(snapshotCost(report), { charged: 4, free: 209 });
  assert.deepEqual(snapshotCost('{"output":"snapshot.json"}'), { charged: 0, free: 0 });
  assert.deepEqual(snapshotCost("not json"), { charged: 0, free: 0 });
});
