// A pick's own time limit (deadline.mjs, #89): no read starts after it, and
// a closure command still reading then is stopped.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closure } from "./closure-run.mjs";
import {
  inTime,
  isOutOfTime,
  OUT_OF_TIME,
  PICK_MS,
  timeoutFor,
  unlessLate,
} from "./deadline.mjs";
import { github, lateReason, never } from "./testing/slow-github.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
// The pick node's timeout, past any comment or depends_on line before it.
const NODE =
  /- id: pick\r?\n(?:\s*(?:#.*|depends_on: .*)\r?\n)*\s*timeout: (\d+)/u;
const lateAt = (deadline) => (error) =>
  isOutOfTime(error) && error.message === lateReason(deadline);

function pickTimeout(queue) {
  const path = `archon-pbi-${queue}-queue/pbi-${queue}-queue.yaml`;
  const node = NODE.exec(readFileSync(join(PACK, path), "utf8"));
  assert.ok(node, `the ${queue} queue's pick node sets a timeout`);
  return Number(node[1]);
}

test("the 8-minute limit leaves every pick node 2 minutes to report", () => {
  assert.equal(PICK_MS, 8 * 60_000);
  for (const queue of ["refine", "build", "merge"]) {
    const timeout = pickTimeout(queue);
    const said = `the ${queue} queue's pick node times out at ${timeout} ms`;
    assert.ok(timeout - PICK_MS >= 2 * 60_000, said);
  }
});

test("no read starts past the limit, and no limit means no timeout", () => {
  const deadline = Date.parse("2026-12-09T22:38:00Z");
  assert.equal(timeoutFor(deadline, deadline - 1500.5), 1501);
  assert.equal(timeoutFor(null), 0);
  assert.doesNotThrow(() => inTime(null));
  for (const now of [deadline, deadline + 1]) {
    assert.throws(() => inTime(deadline, now), lateAt(deadline));
  }
  assert.ok(lateReason(deadline).startsWith(OUT_OF_TIME));
  const passed = () => inTime(deadline, deadline);
  assert.equal(unlessLate(passed, (error) => error.deadline), deadline);
  const unread = () => unlessLate(never("the Project"), () => "late");
  assert.throws(unread, /the Project was read/u);
});

test("a closure command still reading at the limit is stopped", () => {
  const { ran, reads } = github({ slow: ["snapshot"] });
  const started = Date.now();
  const deadline = started + 500;
  const args = ["snapshot", "--repository=o/r", "--output=s.json"];
  const read = () => closure(args, reads.run, deadline);
  assert.throws(read, lateAt(deadline));
  const quick = "the stubbed read would have run a minute";
  assert.ok(Date.now() - started < 15_000, quick);
  assert.throws(read, isOutOfTime);
  assert.deepEqual(ran, ["snapshot"], "the second command never started");
});
