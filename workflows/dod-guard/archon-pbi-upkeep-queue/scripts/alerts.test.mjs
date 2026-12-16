import assert from "node:assert/strict";
import { test } from "node:test";
import { alertOf, planUpkeep, readAlerts, readFiled } from "./alerts.mjs";
import { apply, fakeGitHub, PROJECT, queueComment, raw, refused } from "./testing/github.mjs";

test("readAlerts keeps open alerts with a live advisory, and a refused read stops with GitHub's words", () => {
  const withdrawn = raw(3, { security_advisory: { ...raw(3).security_advisory, withdrawn_at: "2026-02-01T00:00:00Z" } });
  const gh = fakeGitHub({ alerts: [raw(1), { ...raw(2), state: "fixed" }, withdrawn] });
  assert.deepEqual(
    readAlerts(gh.run, "o/r").map(({ number }) => number),
    [1],
  );
  const denied = () => refused("gh: Resource not accessible by integration (HTTP 403)");
  assert.throws(
    () => readAlerts(denied, "o/r"),
    /Dependabot alerts failed: gh: Resource not accessible by integration \(HTTP 403\); .*security_events/u,
  );
});

test("planUpkeep files one issue per package and manifest, most severe first, then oldest, up to the limit", () => {
  const alerts = [
    raw(1, { name: "a", severity: "low", day: 1 }),
    raw(2, { name: "b", severity: "critical", day: 9 }),
    raw(3, { name: "c", severity: "high", day: 2 }),
    raw(4, { name: "c", severity: "medium", day: 3 }),
    raw(5, { name: "c", manifest: "web/package-lock.json", severity: "high", day: 1 }),
  ].map(alertOf);
  const plan = planUpkeep({ alerts, filed: [], limit: 3 });
  assert.deepEqual(
    plan.actions.map(({ kind, alerts: members }) => [kind, members.map(({ number }) => number)]),
    [
      ["file", [2]],
      ["file", [5]],
      ["file", [3, 4]],
    ],
  );
  assert.equal(plan.waiting, 4);
});

// refine-backlog-item rewrites the issue body, so the markers there may go.
// The queue's own comment keeps them.
test("an alert marked in the queue's comment stays tracked after refinement rewrote the body", (t) => {
  const marks = "<!-- pbi-upkeep group:npm/lodash/package-lock.json -->\n<!-- pbi-upkeep dependabot:1 -->";
  const gh = fakeGitHub({
    alerts: [raw(1)],
    issues: [{ number: 12, state: "OPEN", body: "## Summary\n\nrefined" }],
    comments: { 12: [queueComment(`## Dependabot alerts\n\n${marks}`)] },
    items: { 12: "Backlog" },
  });
  const plan = planUpkeep({ alerts: readAlerts(gh.run, "o/r"), filed: readFiled(gh.run, "o/r", PROJECT), limit: 10 });
  assert.deepEqual([plan.actions, plan.repairs, plan.stale], [[], [], []]);
  const later = planUpkeep({ alerts: [raw(1), raw(7)].map(alertOf), filed: readFiled(gh.run, "o/r", PROJECT), limit: 10 });
  assert.deepEqual(
    later.actions.map(({ kind, issue, alerts }) => [kind, issue, alerts.map(({ number }) => number)]),
    [["comment", 12, [7]]],
  );
  const written = apply(gh, t, [raw(1), raw(7)].map(alertOf));
  assert.deepEqual(written.commented, [{ key: "npm/lodash/package-lock.json", issue: 12, alerts: [7] }]);
  assert.match(gh.state.comments[12].at(-1).body, /<!-- pbi-upkeep dependabot:7 -->[\s\S]*Alert #7 \(high\)/u);
});

test("an alert whose issue was closed is reported, never filed again, and a stranger cannot mark one", () => {
  const filed = [
    { number: 12, open: false, body: new Set(["<!-- pbi-upkeep dependabot:1 -->"]), comments: new Set() },
  ];
  const plan = planUpkeep({ alerts: [raw(1)].map(alertOf), filed, limit: 10 });
  assert.deepEqual([plan.actions, plan.stale], [[], [{ alert: 1, issues: [12] }]]);
  const gh = fakeGitHub({
    issues: [{ number: 12, state: "OPEN", body: "" }],
    comments: { 12: [queueComment("<!-- pbi-upkeep dependabot:1 -->", "NONE")] },
  });
  const unmarked = planUpkeep({ alerts: [raw(1)].map(alertOf), filed: readFiled(gh.run, "o/r", PROJECT), limit: 10 });
  assert.deepEqual(
    unmarked.actions.map(({ kind }) => kind),
    ["file"],
  );
});
