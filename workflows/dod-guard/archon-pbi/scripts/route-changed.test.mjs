// A route that finds the Project changed while it read it stops with its
// issue still in its queue instead of failing the run (#205, E2). A real read
// failure still fails it.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { OFFLINE, unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { settleRoot } from "./pbi-close.mjs";
import { routeOf } from "./pbi-route.mjs";
import { readQueue } from "./queue.mjs";
import { changing, failingSnapshot } from "./testing/failing-snapshot.mjs";
import { never } from "./testing/slow-github.mjs";

// The route step of a run that holds #42, whose Project read goes through the
// real closure commands (closure-run.mjs) against `reads`.
const routeIn = (t, reads, queue = "build") => {
  const dir = scratch(t, "pbi-route-changed-");
  const args = { queue, repository: "o/r", dir, issue: "42", history: join(dir, "history.json") };
  const queueOf = (options) => readQueue(options, reads);
  return { dir, routed: () => routeOf(args, { queueOf, pendingOf: never("the owner's answer") }) };
};

test("E2: a route that found the Project changed stops, runs no stage and says so", (t) => {
  const { ran, reads } = changing(42, 44);
  const { routed } = routeIn(t, reads);

  const stopped = routed();

  assert.deepEqual([stopped.action, stopped.issue, stopped.at], ["stop", 42, "build"]);
  const said = /^The Project changed while it was read \(the read found 42 items and the Project reports 44\), .*the next tick reads the Project again$/u;
  assert.match(stopped.reason, said);
  assert.deepEqual(Object.keys(stopped).sort(), ["action", "at", "issue", "reason"]);
  assert.deepEqual(ran, ["snapshot"]);
});

test("E2: the stopped route leaves #42 in its queue: close parks nothing and reads the Project no more", (t) => {
  const { reads } = changing(42, 44);
  const { dir, routed } = routeIn(t, reads, "merge");
  const stopped = routed();
  writeFileSync(join(dir, "route.json"), JSON.stringify(stopped));

  const root = { queue: "merge", repository: "o/r", dir, past: [], number: 42, limit: null, max: 20 };
  const closed = settleRoot(root, { queueOf: never("the Project"), failedOf: () => null });

  assert.deepEqual(closed, { fields: { parked: false, issue: 42, reason: stopped.reason }, code: 0 });
});

test("Keeps: a snapshot that fails with a refusal or a missing scope still fails the route", (t) => {
  const line =
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: " +
    "gh: Resource not accessible by personal access token (HTTP 403)";
  const { routed } = routeIn(t, failingSnapshot(line).reads);

  assert.throws(routed, (error) => error.name !== "ProjectChanged" && error.stderr.includes("HTTP 403"));
});

test("Keeps: a lost connection still reaches the route's wait for the connection, not its stop", (t) => {
  const line =
    "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: " +
    "dial tcp: lookup api.github.com: no such host";
  const { routed } = routeIn(t, failingSnapshot(line).reads);

  const lost = unlessOffline(routed, (reason) => ({ offline: reason }));

  assert.ok(lost.offline.startsWith(OFFLINE), JSON.stringify(lost));
});
