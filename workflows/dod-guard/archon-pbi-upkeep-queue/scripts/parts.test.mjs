import assert from "node:assert/strict";
import { test } from "node:test";
import { alertOf } from "./alerts.mjs";
import { ISSUE_BODY_LIMIT } from "./parts.mjs";
import { issueTextOf } from "./texts.mjs";
import { apply, done, fakeGitHub, raw } from "./testing/github.mjs";

const KEY = "npm/lodash/package-lock.json";
// A summary of 83 characters, the length #195 measured.
const SUMMARY = `${"Prototype pollution in a merge helper lets a crafted payload change data".padEnd(82, "x")}.`;
const alert = (number, severity = "low", name = "lodash") =>
  raw(number, { name, severity, security_advisory: { ...raw(number).security_advisory, severity, summary: SUMMARY } });
// 40 alerts: numbers 38 to 40 are critical, the other 37 are low.
const forty = () => Array.from({ length: 40 }, (_, at) => alert(at + 1, at >= 37 ? "critical" : "low")).map(alertOf);
const markers = (text) =>
  [...text.matchAll(/<!-- pbi-upkeep dependabot:(\d+) -->/gu)].map(([, number]) => Number(number));
const titlesOf = (gh) =>
  gh.calls.filter((call) => call.startsWith("issue create")).map((call) => /--title (.*) --body-file/u.exec(call)[1]);

// An issue text of exactly `length` characters for SIZED low alerts of one package:
// every summary is padded by an even share of what the unpadded text lacks, so
// the length is the bound itself or one over it, not a size the dealing chose.
const SIZED = 11;
const padded = (number, extra) =>
  raw(number, {
    name: "lodash",
    severity: "low",
    security_advisory: {
      ...raw(number).security_advisory,
      severity: "low",
      summary: `${SUMMARY.slice(0, -1)}${"y".repeat(extra)}.`,
    },
  });
const issueLength = (alerts) => issueTextOf({ key: KEY, alerts }, "run-1").body.length;
function sized(length) {
  const build = (extras) => extras.map((extra, at) => alertOf(padded(at + 1, extra)));
  const room = length - issueLength(build(Array(SIZED).fill(0)));
  assert.ok(room > 0 && room < SIZED * 100, `${room} characters to pad`);
  const alerts = build(Array.from({ length: SIZED }, (_, at) => Math.floor(room / SIZED) + (at < room % SIZED ? 1 : 0)));
  assert.equal(issueLength(alerts), length);
  return alerts;
}
const numbersOf = (count) => Array.from({ length: count }, (_, at) => at + 1);

test("E1: 40 alerts are filed as several issues of at most 4000 characters, each alert in full in exactly one", (t) => {
  assert.equal(SUMMARY.length, 83);
  const gh = fakeGitHub();
  const written = apply(gh, t, forty());
  const { issues, comments } = gh.state;
  assert.ok(issues.length > 1 && issues.length < 40, `${issues.length} issues`);
  assert.equal(written.filed.length, issues.length);
  for (const [at, issue] of issues.entries()) {
    const mine = written.filed[at].alerts;
    assert.ok(issue.body.length <= ISSUE_BODY_LIMIT, `issue ${at + 1} has ${issue.body.length} characters`);
    assert.deepEqual(markers(issue.body), mine);
    assert.deepEqual(markers(comments[issue.number][0].body), mine);
    assert.match(issue.body, /<!-- pbi-upkeep group:npm\/lodash\/package-lock\.json -->/u);
    for (const number of mine) {
      const line = issue.body.split("\n").find((text) => text.startsWith(`- Alert #${number} (`));
      assert.ok(line?.includes(SUMMARY) && line.includes(`GHSA-${number}`), `alert #${number} is not listed in full`);
    }
  }
  const filed = written.filed.flatMap(({ alerts }) => alerts).sort((a, b) => a - b);
  assert.deepEqual(filed, Array.from({ length: 40 }, (_, at) => at + 1));
  assert.deepEqual(apply(gh, t, forty()), done());
  assert.equal(gh.state.issues.length, issues.length);
});

test("E1: each part's title names the package, its alerts and its place in the set", (t) => {
  const gh = fakeGitHub();
  apply(gh, t, forty());
  const titles = titlesOf(gh);
  assert.equal(titles.length, gh.state.issues.length);
  titles.forEach((title, at) => {
    assert.match(title, /^Upgrade lodash in package-lock\.json: \d+ Dependabot alerts? \(#\d+/u);
    assert.ok(title.endsWith(`, part ${at + 1} of ${titles.length}`), title);
  });
  assert.ok(titles[0].includes("(#38, #39, #40, #1, "), titles[0]);
  assert.ok(titles[0].includes("), critical, part 1 of"), titles[0]);
  assert.ok(titles[1].includes("), low, part 2 of"), titles[1]);
});

test("E2: the first part lists the critical alerts first, and every part points to the others", (t) => {
  const gh = fakeGitHub();
  const written = apply(gh, t, forty());
  const [first] = gh.state.issues;
  const listed = [...first.body.matchAll(/^- Alert #(\d+) \((\w+)\)/gmu)].map(([, number, severity]) => [
    Number(number),
    severity,
  ]);
  assert.deepEqual(listed.slice(0, 3), [[38, "critical"], [39, "critical"], [40, "critical"]]);
  assert.ok(listed.slice(3).every(([, severity]) => severity === "low"));
  for (const issue of gh.state.issues) {
    assert.match(issue.body, /The other \d+ are in the other parts/u);
    assert.match(issue.body, /One upgrade of this dependency usually fixes every alert, so once one part is built/u);
    assert.match(issue.body, /the other parts can be closed\./u);
  }
  assert.ok(written.filed.slice(1).flatMap(({ alerts }) => alerts).every((number) => number < 38));
});

test("Keeps: a package that fits within 4000 characters is filed as one issue, worded as before", (t) => {
  const gh = fakeGitHub();
  const written = apply(gh, t, [1, 2, 3, 4, 5].map((number) => alertOf(alert(number))));
  assert.deepEqual(written.filed, [{ key: KEY, issue: 40, alerts: [1, 2, 3, 4, 5] }]);
  const [issue] = gh.state.issues;
  assert.doesNotMatch(issue.body, /part \d+ of|other parts/u);
  assert.match(issue.body, /Dependabot reports 5 Dependabot alerts on this dependency:/u);
  assert.deepEqual(titlesOf(gh), ["Upgrade lodash in package-lock.json: 5 Dependabot alerts, low"]);
});

test("Keeps: a package split into parts counts as one package toward the run's limit", (t) => {
  const gh = fakeGitHub();
  const express = Array.from({ length: 40 }, (_, at) => alertOf(alert(100 + at, "low", "express")));
  const written = apply(gh, t, [...forty(), ...express], 1);
  assert.deepEqual([...new Set(written.filed.map(({ key }) => key))], [KEY]);
  assert.ok(written.filed.length > 1);
});

test("Keeps: a new alert on a package whose parts wait in Backlog is added to the first part as a comment", (t) => {
  const first = fakeGitHub();
  apply(first, t, forty());
  const items = Object.fromEntries(first.state.issues.map(({ number }) => [number, "Backlog"]));
  const next = fakeGitHub({ issues: first.state.issues, comments: first.state.comments, items });
  const written = apply(next, t, [...forty(), alertOf(alert(99))]);
  assert.deepEqual(written, { ...done(), commented: [{ key: KEY, issue: 40, alerts: [99] }] });
});

test("Keeps: a package whose issue text is exactly 4000 characters is filed as one issue, worded as before", (t) => {
  const gh = fakeGitHub();
  const written = apply(gh, t, sized(ISSUE_BODY_LIMIT));
  assert.deepEqual(written.filed, [{ key: KEY, issue: 40, alerts: numbersOf(SIZED) }]);
  const [issue] = gh.state.issues;
  // createIssue ends the body file with a newline, which GitHub trims.
  assert.equal(issue.body.trimEnd().length, ISSUE_BODY_LIMIT);
  assert.doesNotMatch(issue.body, /part \d+ of|other parts/u);
  assert.deepEqual(titlesOf(gh), [`Upgrade lodash in package-lock.json: ${SIZED} Dependabot alerts, low`]);
});

test("E1: a package whose issue text is 4001 characters is filed as parts of at most 4000, each alert in one", (t) => {
  const gh = fakeGitHub();
  const written = apply(gh, t, sized(ISSUE_BODY_LIMIT + 1));
  const { issues } = gh.state;
  assert.ok(issues.length > 1, `${issues.length} issues`);
  for (const [at, issue] of issues.entries()) {
    assert.ok(issue.body.length <= ISSUE_BODY_LIMIT, `part ${at + 1} has ${issue.body.length} characters`);
    assert.deepEqual(markers(issue.body), written.filed[at].alerts);
  }
  assert.deepEqual(issues.flatMap(({ body }) => markers(body)).sort((a, b) => a - b), numbersOf(SIZED));
  titlesOf(gh).forEach((title, at, titles) => assert.ok(title.endsWith(`, part ${at + 1} of ${titles.length}`), title));
});

// Part 1 (#40) is filed whole and in Backlog, and the run stops while it comments
// on part 2 (#41), as `failComment` does. `items` is the Project the fake reads,
// where production's inBacklog has put #40.
const stopped = (t, status) => {
  const items = {};
  const gh = fakeGitHub({ failComment: 41, items });
  assert.throws(() => apply(gh, t, forty()), /commenting on #41 failed/u);
  assert.deepEqual(gh.state.issues.map(({ number }) => number), [40, 41]);
  items[40] = status;
  const unfiled = numbersOf(40).filter((number) => !gh.state.issues.some(({ body }) => markers(body).includes(number)));
  assert.ok(unfiled.length > 0 && unfiled.length < 40, `${unfiled.length} alerts not yet filed`);
  return { gh, unfiled };
};

test("a filing that stops between its parts adds the unfiled alerts as a comment on the part waiting in Backlog", (t) => {
  const { gh, unfiled } = stopped(t, "Backlog");
  const written = apply(gh, t, forty());
  assert.deepEqual(written, { ...done(), repaired: [41], commented: [{ key: KEY, issue: 40, alerts: unfiled }] });
  assert.equal(gh.state.issues.length, 2);
  assert.deepEqual(markers(gh.state.comments[40].at(-1).body), unfiled);
  const marked = [...gh.state.issues.flatMap(({ body }) => markers(body)), ...unfiled];
  assert.deepEqual(marked.sort((a, b) => a - b), numbersOf(40));
  assert.deepEqual(apply(gh, t, forty()), done());
});

test("a filing that stops between its parts files the unfiled alerts as new parts once part 1 left Backlog", (t) => {
  const { gh, unfiled } = stopped(t, "In progress");
  const written = apply(gh, t, forty());
  assert.equal(written.repaired[0], 41);
  assert.deepEqual(written.commented, []);
  assert.deepEqual(written.filed.flatMap(({ alerts }) => alerts).sort((a, b) => a - b), unfiled);
  const marked = gh.state.issues.flatMap(({ body }) => markers(body));
  assert.deepEqual([...marked].sort((a, b) => a - b), numbersOf(40));
  assert.deepEqual(apply(gh, t, forty()), done());
});
