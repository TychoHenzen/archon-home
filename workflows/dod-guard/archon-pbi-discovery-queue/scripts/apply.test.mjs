import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { discoveriesOf } from "../../archon-pbi/scripts/discoveries.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { applyDecisions } from "./apply.mjs";
import { PLAYER_BODY_LIMIT } from "./decisions.mjs";
import { apply, bodyOf, github, writes } from "./testing/apply.mjs";
import { DROP, FILE, PLAYER, QUEUE, TRACK } from "./testing/decisions.mjs";
import { fakeGitHub } from "./testing/github.mjs";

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

// --- A player write-up over its size limit (archon-home#190) ---

const LONG = PLAYER(5200, { key: "long-write-up", refs: ["12/100/0"] });
const SHORT = PLAYER(2500, { key: "short-write-up", refs: ["12/100/1"] });

// E1: a write-up too long to refine waits, and the others of the run are filed.
test("E1: a 5200-character player write-up is not filed and its record waits, while a 2500-character one is", (t) => {
  const gh = github();
  apply(t, gh, [LONG, SHORT, { ...DROP, key: "fixed-at-base", refs: ["15/200/0"] }]);
  assert.equal(gh.count("issue create"), 1);
  assert.equal(bodyOf(gh).trim().length, 2500);
  assert.match(bodyOf(gh), /<!-- pbi-discovery 12\/100\/1 -->/u);
  const decisions = discoveriesOf(gh.comment(100)).data.records.map(({ decision }) => decision?.outcome ?? null);
  assert.deepEqual(decisions, [null, "file"], "the record behind the long write-up is still undecided");
  assert.equal(gh.count("issue edit 12 --repo o/r --remove-label"), 0, "so its issue keeps the label that queues it");
});

// E2: the report names the write-up that was too long.
test("E2: the report names the write-up by its title, with its length, the limit and that its record waits", (t) => {
  const gh = github();
  const written = apply(t, gh, [LONG, SHORT, { ...DROP, key: "fixed-at-base", refs: ["15/200/0"] }]);
  assert.deepEqual(
    written.filed.map(({ key }) => key),
    ["short-write-up"],
    "a write-up that was not filed is not listed as filed",
  );
  assert.equal(written.tooLong.length, 1);
  const [entry] = written.tooLong;
  assert.deepEqual(
    [entry.key, entry.title, entry.length, entry.limit, entry.waiting],
    ["long-write-up", LONG.title, 5200, PLAYER_BODY_LIMIT, ["12/100/0"]],
  );
  assert.match(entry.reason, /5200 characters, over the 4000/u);
  assert.match(entry.reason, /records wait/u);
});

test("Keeps: a run with no over-long write-up reports none, and nothing is written for a refusal", (t) => {
  const gh = github();
  const dropped = { ...DROP, key: "dropped", refs: ["12/100/0"] };
  const fixed = { ...DROP, key: "fixed-at-base", refs: ["15/200/0"] };
  const written = apply(t, gh, [SHORT, dropped, fixed]);
  assert.equal("tooLong" in written, false);
  const refused = github();
  assert.throws(() => apply(t, refused, [LONG, { ...SHORT, kind: "other" }]), /nothing was written: /u);
  assert.equal(writes(refused), 0);
});

test("a write-up that an earlier pass already filed is found by its marker, whatever its length", (t) => {
  const gh = github({ earlier: [{ number: 33, body: "<!-- pbi-discovery 12/100/0 -->\n## Idea" }] });
  const written = apply(t, gh, [LONG, SHORT, { ...DROP, key: "fixed-at-base", refs: ["15/200/0"] }]);
  assert.deepEqual(written.filed[0], { key: "long-write-up", issue: 33 });
  assert.equal("tooLong" in written, false);
});
