import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { discoveriesOf } from "../../archon-pbi/scripts/discoveries.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { applyDecisions } from "./apply.mjs";
import { FILE, QUEUE, TRACK } from "./testing/decisions.mjs";
import { fakeGitHub, record, recordComment } from "./testing/github.mjs";

function github(given = {}) {
  const comments = {
    12: [recordComment(100, 12, [record("A"), record("B")])],
    15: [recordComment(200, 15, [record("C"), record("E")])],
  };
  return fakeGitHub({ comments, ...given });
}

test("apply files, tracks and writes each decision back, and unlabels a settled issue", (t) => {
  const gh = github();
  const written = applyDecisions(gh.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d1", scratch: scratch(t) });
  assert.deepEqual(written, {
    filed: [{ key: "retry-flag-comment", issue: 40 }],
    tracked: [{ key: "known-sync-gap", issue: 20 }],
    dropped: [],
  });
  assert.equal(gh.count("issue create"), 1);
  assert.equal(gh.count("label create pbi-housekeeping --repo o/r"), 1);
  const create = gh.calls.find((call) => call.slice(1, 3).join(" ") === "issue create");
  assert.equal(create.at(-1), "pbi-housekeeping", "the combined housekeeping issue carries its label");
  const statusWrite = gh.calls.find((call) => call[0] === process.execPath && call[1].includes("project-status.mjs"));
  assert.equal(statusWrite.at(-2), "Backlog");
  const first = discoveriesOf(gh.comment(100)).data.records.map(({ decision }) => decision);
  assert.deepEqual(first[0], { outcome: "file", issue: 40, reason: "real at main and not tracked", run: "d1", sha: "abc123" });
  assert.equal(first[1].issue, 40);
  const second = discoveriesOf(gh.comment(200)).data.records.map(({ decision }) => decision?.outcome ?? null);
  assert.deepEqual(second, ["track", null]);
  assert.equal(gh.count("issue edit 12 --repo o/r --remove-label"), 1);
  assert.equal(gh.count("issue edit 15 --repo o/r --remove-label"), 0);
});

test("a failed check writes nothing, and a filing found by its marker is not filed again", (t) => {
  const closed = fakeGitHub({ states: { 20: "CLOSED" } });
  assert.throws(
    () => applyDecisions(closed.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d1", scratch: scratch(t) }),
    /nothing was written: known-sync-gap is tracked by #20, which is not open/u,
  );
  assert.equal(closed.calls.filter((call) => /create|PATCH|POST|edit/u.test(call.join(" "))).length, 0);
  const comments = github();
  const resumed = fakeGitHub({
    comments: { 12: [comments.comment(100)], 15: [comments.comment(200)] },
    earlier: [{ number: 33, body: "<!-- pbi-discovery 12/100/1 -->\n## Idea" }],
  });
  const written = applyDecisions(resumed.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d2", scratch: scratch(t) });
  assert.equal(written.filed[0].issue, 33);
  assert.equal(resumed.count("issue create"), 0);
});

test("while a combined housekeeping issue is open, a run adds its records there and files no second one", (t) => {
  const open = github({ housekeeping: { "o/r": [61, 52] } });
  assert.throws(
    () => applyDecisions(open.run, { repository: "o/r", queue: QUEUE, decisions: [FILE, TRACK], runId: "d1", scratch: scratch(t) }),
    /nothing was written: retry-flag-comment files a housekeeping issue while #52 is open as the combined one: track its records there/u,
  );
  assert.equal(open.calls.filter((call) => /create|PATCH|POST|edit/u.test(call.join(" "))).length, 0);
  const item = "- The sync comments name --retries, which cli.ts no longer parses (src/a.ts:1).";
  const added = { ...FILE, outcome: "track", title: "", idea: "", context: "", questions: [], issue: 52, comment: item };
  const written = applyDecisions(open.run, { repository: "o/r", queue: QUEUE, decisions: [added, TRACK], runId: "d1", scratch: scratch(t) });
  assert.deepEqual(written.tracked, [
    { key: "retry-flag-comment", issue: 52 },
    { key: "known-sync-gap", issue: 20 },
  ]);
  assert.equal(open.count("issue create"), 0);
  const [comment] = open.posted.filter(({ endpoint }) => endpoint === "repos/o/r/issues/52/comments");
  assert.match(comment.body, /^<!-- pbi-discovery 12\/100\/0 -->\n<!-- pbi-discovery 12\/100\/1 -->\n- The sync comments name --retries/u);
  assert.match(comment.body, /Found by #12 \(pbi-build-queue run run-100\); added by pbi-discovery-queue run `d1`\.$/u);
});

test("a defect of the workflow itself goes to the tool's own repository, which names the product's root in full", (t) => {
  const gh = github();
  const tool = { ...FILE, kind: "player", repository: "TychoHenzen/archon-home", title: "The build queue starts a root past a parked one" };
  const known = { ...TRACK, repository: "TychoHenzen/dod-guard" };
  const written = applyDecisions(gh.run, { repository: "o/r", queue: QUEUE, decisions: [tool, known], runId: "d1", scratch: scratch(t) });
  assert.deepEqual(written, {
    filed: [{ key: "retry-flag-comment", issue: 40, repository: "TychoHenzen/archon-home" }],
    tracked: [{ key: "known-sync-gap", issue: 20, repository: "TychoHenzen/dod-guard" }],
    dropped: [],
  });
  const create = gh.calls.find((call) => call.slice(1, 3).join(" ") === "issue create");
  assert.deepEqual([create[4], create.includes("--label")], ["TychoHenzen/archon-home", false]);
  assert.match(readFileSync(create[create.indexOf("--body-file") + 1], "utf8"), /Found by o\/r#12 \(pbi-build-queue run run-100\), and checked against o\/r's main at abc123/u);
  assert.equal(gh.count("issue list --repo TychoHenzen/archon-home --author @me"), 1);
  assert.equal(gh.count("issue list --repo o/r --author @me"), 0);
  assert.ok(gh.calls.some((call) => call[0] === process.execPath && call.includes("--repository=TychoHenzen/archon-home")));
  assert.equal(gh.count("issue view 20 --repo TychoHenzen/dod-guard"), 1);
  const [comment] = gh.posted.filter(({ endpoint }) => endpoint === "repos/TychoHenzen/dod-guard/issues/20/comments");
  assert.match(comment.body, /Found by o\/r#15 \(pbi-merge-queue run run-200\)/u);
  const decision = discoveriesOf(gh.comment(100)).data.records[0].decision;
  assert.deepEqual(decision, { outcome: "file", issue: 40, repository: "TychoHenzen/archon-home", reason: "real at main and not tracked", run: "d1", sha: "abc123" });
  assert.match(gh.comment(100).body, /Decision: filed as TychoHenzen\/archon-home#40/u);
  assert.match(gh.comment(200).body, /Decision: tracked on TychoHenzen\/dod-guard#20/u);
});
