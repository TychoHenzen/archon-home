// What the digest says of a run that has been live for hours (run-stuck.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { collected } from "./collect.mjs";
import { run } from "./testing/runs.mjs";
import { digestOver } from "./testing/window-digest.mjs";

const NOW = Date.parse("2026-12-23T10:43:00Z");
const stuckOf = ({ id, binding, status, ageHours, workflow }) => ({ id, binding, status, ageHours, workflow });

// E2: the 12 hours to 10:43 UTC on 2026-12-23.
test("E2: a run pending since before the window is listed as stuck with its binding, status and age", (t) => {
  const dispatch = run({
    workflow: "pbi-dispatch",
    status: "pending",
    binding: "write-off-pbi-dispatch",
    at: "2026-12-22T15:43:00Z",
  });
  const building = run({ workflow: "pbi-build-work", status: "running", binding: null, at: "2026-12-23T07:43:00Z" });
  const { digest } = digestOver(t, [], { now: NOW, hours: 12, live: [dispatch, building] });

  assert.deepEqual(digest.stuck.map(stuckOf), [
    { id: dispatch.id, binding: "write-off-pbi-dispatch", status: "pending", ageHours: 19, workflow: "pbi-dispatch" },
  ]);
  assert.equal(digest.stuck[0].startedAt, "2026-12-22T15:43:00Z");
  assert.match(collected(digest).reason, /, 0 stopped bindings, 1 stuck runs/u);
  assert.equal(collected(digest).state, "ready");
});

test("a paused run and a run live under 8 hours are not stuck", (t) => {
  const paused = run({ workflow: "pbi-ask", status: "paused", binding: null, at: "2026-12-21T10:00:00Z" });
  const edge = run({ workflow: "pbi-build-work", status: "running", binding: null, at: "2026-12-23T02:43:00Z" });
  const { digest } = digestOver(t, [], { now: NOW, hours: 12, live: [paused, edge] });

  assert.deepEqual(digest.stuck, []);
  assert.equal(collected(digest).state, "quiet");
});
