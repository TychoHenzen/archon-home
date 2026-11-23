import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { alertOf, applyUpkeep, issueTextOf, LABEL, planUpkeep, readAlerts, readFiled } from "./upkeep.mjs";

const raw = (number, { name = "lodash", manifest = "package-lock.json", severity = "high", day = 1, ...rest } = {}) => ({
  number,
  state: "open",
  html_url: `https://github.com/o/r/security/dependabot/${number}`,
  created_at: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`,
  dependency: { package: { ecosystem: "npm", name }, manifest_path: manifest, scope: "runtime" },
  security_advisory: { ghsa_id: `GHSA-${number}`, cve_id: `CVE-2026-${number}`, summary: `Flaw ${number}.`, severity, withdrawn_at: null },
  security_vulnerability: {
    package: { ecosystem: "npm", name },
    severity,
    vulnerable_version_range: "< 4.17.21",
    first_patched_version: { identifier: "4.17.21" },
  },
  ...rest,
});

const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const refused = (stderr) => ({ status: 1, stdout: "", stderr });
const PROJECT = { ownerLogin: "o", basePath: "users/o", number: 2, title: "p" };
const FIELDS = [{ id: 2, node_id: "PVTSSF_status", name: "Status", options: [{ id: "aa", name: { raw: "Backlog" } }] }];
const queueComment = (body, association = "OWNER") => ({ id: 1, author_association: association, body });

// A fake GitHub with issues and their comments. A create adds the issue and a
// comment post adds the comment, so a second pass reads what the first wrote.
// `failComment` refuses the next comment post on that issue once.
function fakeGitHub({ alerts = [], issues = [], comments = {}, items = {}, failComment = null } = {}) {
  const calls = [];
  const state = { issues: [...issues], comments: structuredClone(comments), failComment };
  const run = (command, args) => {
    const joined = args.join(" ");
    calls.push(command === process.execPath ? `node ${args[0].split(/[\\/]/u).at(-1)}` : joined);
    if (command === process.execPath) {
      return joined.includes("linked-project.mjs") ? ok({ project: PROJECT }) : ok({});
    }
    if (joined.includes("dependabot/alerts")) {
      return ok([alerts]);
    }
    if (joined.startsWith(`issue list --repo o/r --label ${LABEL}`)) {
      return ok(state.issues);
    }
    if (/^api --paginate --slurp repos\/o\/r\/issues\/\d+\/comments/u.test(joined)) {
      return ok([state.comments[Number(/issues\/(\d+)/u.exec(joined)[1])] ?? []]);
    }
    if (joined.startsWith("label create")) {
      return ok("");
    }
    if (joined.startsWith("issue create")) {
      const number = 40 + state.issues.length;
      state.issues.push({ number, state: "OPEN", body: readFileSync(args[args.indexOf("--body-file") + 1], "utf8") });
      return ok(`https://github.com/o/r/issues/${number}\n`);
    }
    if (/^api -X POST repos\/o\/r\/issues\/\d+\/comments/u.test(joined)) {
      const issue = Number(/issues\/(\d+)/u.exec(joined)[1]);
      if (state.failComment === issue) {
        state.failComment = null;
        return refused("HTTP 502");
      }
      const { body } = JSON.parse(readFileSync(args.at(-1), "utf8"));
      state.comments[issue] = [...(state.comments[issue] ?? []), queueComment(body)];
      return ok({ id: 9 });
    }
    if (joined.startsWith("api graphql")) {
      const number = Number(args.at(-1).split("=")[1]);
      const nodes = items[number] ? [{ fullDatabaseId: 7, project: { number: 2, owner: { login: "o" } }, fieldValueByName: { name: items[number] } }] : [];
      return ok({ data: { repository: { issue: { fullDatabaseId: "1", url: "u", projectItems: { nodes, pageInfo: { hasNextPage: false } } } } } });
    }
    if (joined.startsWith("api -X POST users/o/projectsV2")) {
      return ok({ id: 555 });
    }
    if (joined.includes("/fields")) {
      return ok(FIELDS);
    }
    throw new Error(`unexpected call: ${command} ${joined}`);
  };
  return { run, calls, state };
}

const done = () => ({ filed: [], commented: [], repaired: [] });
const apply = (gh, t, alerts, limit = 10) =>
  applyUpkeep(gh.run, { repository: "o/r", alerts, limit, runId: "run-1", scratch: scratch(t), done: done() });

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

test("a new issue's text keeps add-backlog-idea's layout and names an alert with no patched version", () => {
  const unpatched = raw(3, { security_vulnerability: { ...raw(3).security_vulnerability, first_patched_version: null } });
  const text = issueTextOf({ key: "npm/lodash/package-lock.json", alerts: [raw(1), unpatched].map(alertOf) }, "run-1");
  assert.equal(text.problem, "");
  assert.equal(text.title, "Upgrade lodash in package-lock.json: 2 Dependabot alerts, high");
  assert.match(text.body, /No patched version exists yet for alert #3\./u);
});
