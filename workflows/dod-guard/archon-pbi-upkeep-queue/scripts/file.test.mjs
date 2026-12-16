import assert from "node:assert/strict";
import { test } from "node:test";
import { alertOf, LABEL } from "./alerts.mjs";
import { apply, done, fakeGitHub, queueComment, raw } from "./testing/github.mjs";

// Past Backlog an issue's scope is settled, so a comment there would go
// unread. The new alert gets an issue of its own, and later alerts join that
// one while it waits in Backlog.
test("a new alert on a package whose issue left Backlog gets its own issue, which names the open one", (t) => {
  const marks = "<!-- pbi-upkeep group:npm/lodash/package-lock.json -->\n<!-- pbi-upkeep dependabot:1 -->";
  const items = { 12: "In Progress" };
  const gh = fakeGitHub({
    issues: [{ number: 12, state: "OPEN", body: "" }],
    comments: { 12: [queueComment(`## Dependabot alerts\n\n${marks}`)] },
    items,
  });
  const written = apply(gh, t, [raw(1), raw(7)].map(alertOf));
  assert.deepEqual(written, { ...done(), filed: [{ key: "npm/lodash/package-lock.json", issue: 41, alerts: [7] }] });
  assert.deepEqual(gh.state.comments[12].length, 1);
  assert.match(gh.state.issues.at(-1).body, /#12 \(Status In Progress\) already covers earlier alerts on this dependency\./u);
  items[41] = "Backlog";
  const next = apply(gh, t, [raw(1), raw(7), raw(8)].map(alertOf));
  assert.deepEqual(next, { ...done(), commented: [{ key: "npm/lodash/package-lock.json", issue: 41, alerts: [8] }] });
});

test("a new issue is created with its markers, then keeps them in a comment, then goes to Backlog, once", (t) => {
  const gh = fakeGitHub();
  const alerts = [raw(1), raw(2, { severity: "critical" })].map(alertOf);
  const written = apply(gh, t, alerts);
  assert.deepEqual(written.filed, [{ key: "npm/lodash/package-lock.json", issue: 40, alerts: [1, 2] }]);
  const order = ["issue create", "api -X POST repos/o/r/issues/40/comments", "node project-status.mjs"].map((prefix) =>
    gh.calls.findIndex((call) => call.startsWith(prefix)),
  );
  assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1])), gh.calls.join("\n"));
  assert.ok(gh.calls.find((call) => call.startsWith("issue create")).endsWith(`--label ${LABEL}`));
  const [issue] = gh.state.issues;
  assert.match(issue.body, /<!-- pbi-upkeep dependabot:2 -->[\s\S]*## Idea[\s\S]*## Context/u);
  assert.match(issue.body, /Alert #2 \(critical\): Flaw 2\. Advisory GHSA-2, CVE-2026-2\. Vulnerable: < 4\.17\.21\. First patched: 4\.17\.21\./u);
  assert.match(gh.state.comments[40][0].body, /^## Dependabot alerts\n\n<!-- pbi-upkeep group:npm\/lodash\/package-lock.json -->/u);
  const again = apply(gh, t, alerts);
  assert.deepEqual(again, done());
  assert.equal(gh.state.issues.length, 1);
});

test("a filing whose comment failed is finished on the next pass, with no second issue", (t) => {
  const gh = fakeGitHub({ failComment: 40 });
  const alerts = [raw(1)].map(alertOf);
  assert.throws(() => apply(gh, t, alerts), /commenting on #40 failed: HTTP 502/u);
  const resumed = apply(gh, t, alerts);
  assert.deepEqual(resumed, { ...done(), repaired: [40] });
  assert.equal(gh.state.issues.length, 1);
  assert.match(gh.state.comments[40][0].body, /<!-- pbi-upkeep dependabot:1 -->/u);
  assert.equal(apply(gh, t, alerts).repaired.length, 0);
});
