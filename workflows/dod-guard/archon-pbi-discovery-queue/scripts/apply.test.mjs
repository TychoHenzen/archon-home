import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { discoveriesOf } from "../../archon-pbi/scripts/discoveries.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { applyDecisions } from "./apply.mjs";
import { COMBINED_BODY_LIMIT, PLAYER_BODY_LIMIT } from "./decisions.mjs";
import { correctionOf } from "./housekeeping.mjs";
import { DROP, FILE, PLAYER, QUEUE, TRACK, WIDE } from "./testing/decisions.mjs";
import { record, recordComment, splitComment, supersedes, trackedComment } from "./testing/comments.mjs";
import { fakeGitHub } from "./testing/github.mjs";

// `given.comments` adds to the discoveries comments of issues 12 and 15.
function github(given = {}) {
  const comments = {
    12: [recordComment(100, 12, [record("A"), record("B")])],
    15: [recordComment(200, 15, [record("C"), record("E")])],
  };
  return fakeGitHub({ ...given, comments: { ...comments, ...given.comments } });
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

// --- The combined housekeeping issue (archon-home#148) ---

const bodyOf = (gh) => {
  const create = gh.calls.find((call) => call.slice(1, 3).join(" ") === "issue create");
  return readFileSync(create[create.indexOf("--body-file") + 1], "utf8");
};
const commentsOn = (gh, issue) => gh.posted.filter(({ endpoint }) => endpoint === `repos/o/r/issues/${issue}/comments`);
const COMBINED = { labels: { 52: ["pbi-housekeeping"] }, housekeeping: { "o/r": [52] } };
const COMBINED_40 = { labels: { 40: ["pbi-housekeeping"] }, housekeeping: { "o/r": [40] } };
const apply = (t, gh, decisions, queue = QUEUE, runId = "d1") =>
  applyDecisions(gh.run, { repository: "o/r", queue, decisions, runId, scratch: scratch(t) });
// FILE's housekeeping record, tracked on the combined issue `issue` instead of filed.
const trackedOn = (issue, comment = "- An item.") => ({
  ...FILE,
  ...{ outcome: "track", title: "", idea: "", context: "", questions: [], items: [] },
  issue,
  comment,
});
const writes = (gh) => gh.calls.filter((call) => /create|PATCH|POST|edit/u.test(call.join(" "))).length;

// E1: #134 was filed at 10773 characters and refinement had to split it.
test("E1: records over 8000 characters file one combined issue of at most 4000, and the rest wait", (t) => {
  const { refs, queue, items, filing } = WIDE(16);
  assert.ok(items.map(({ text }) => text).join("").length > 8000);
  const gh = fakeGitHub({ comments: { 12: [recordComment(100, 12, refs.map((ref, at) => record(`R${at}`)))] } });
  const written = apply(t, gh, [filing], queue);
  assert.equal(gh.count("issue create"), 1, "a run files one housekeeping issue");
  const body = bodyOf(gh);
  assert.ok(body.length <= COMBINED_BODY_LIMIT, `the body is ${body.length} characters`);
  const fitted = items.filter(({ text }) => body.includes(`- ${text}\n`));
  assert.ok(fitted.length >= 3 && fitted.length < items.length, `${fitted.length} of ${items.length} items fit`);
  const waiting = refs.slice(fitted.length);
  assert.deepEqual(written.filed, [{ key: "retry-flag-comment", issue: 40, waiting }]);
  const outcomes = discoveriesOf(gh.comment(100)).data.records.map(({ decision }) => decision?.outcome ?? null);
  assert.deepEqual(outcomes, refs.map((ref, at) => (at < fitted.length ? "file" : null)), "the rest still wait");
  assert.equal(gh.count("issue edit 12 --repo o/r --remove-label"), 0, "so their issue keeps its label");

  // The next day's run finds the new combined issue open and adds them as comments.
  const next = fakeGitHub({ ...COMBINED_40, comments: { 12: [gh.comment(100)] } });
  const rest = { ...queue, records: queue.records.filter(({ ref }) => waiting.includes(ref)) };
  const comment = items.slice(fitted.length).map((item) => `- ${item.text}`).join("\n");
  const added = { ...TRACK, key: "waiting-items", refs: waiting, kind: "housekeeping", issue: 40, comment };
  assert.deepEqual(apply(t, next, [added], rest, "d2").tracked, [{ key: "waiting-items", issue: 40 }]);
  assert.equal(next.count("issue create"), 0);
  assert.equal(commentsOn(next, 40).length, 1);
  assert.match(commentsOn(next, 40)[0].body, new RegExp(`^<!-- pbi-discovery ${waiting[0]} -->`, "u"));
});

// E2: the build queue skips an issue that was split, so a comment there is lost.
test("E2: a split combined issue gets no comment, and the record is filed in a new combined issue", (t) => {
  const split = { ...COMBINED, comments: { 52: [splitComment(900)] } };
  const gh = github(split);
  const written = apply(t, gh, [FILE, TRACK]);
  assert.deepEqual(written.filed, [{ key: "retry-flag-comment", issue: 40 }]);
  assert.equal(gh.count("issue create"), 1);
  const markers = "<!-- pbi-discovery 12\\/100\\/0 -->\n<!-- pbi-discovery 12\\/100\\/1 -->";
  assert.match(bodyOf(gh), new RegExp(`^${markers}\n## Idea\n`, "u"), "the new issue names the record");
  assert.deepEqual(commentsOn(gh, 52), [], "nothing is posted on the split issue");
  assert.deepEqual(discoveriesOf(gh.comment(100)).data.records.map(({ decision }) => decision.issue), [40, 40]);
  assert.equal(commentsOn(gh, 20).length, 1, "a record another open issue covers is still tracked there");

  // A decision that tracks a housekeeping record on the split issue anyway writes nothing.
  const refused = github(split);
  const why = "a combined housekeeping issue that was split or replaced, so no queue builds a comment there";
  const message = new RegExp(`nothing was written: retry-flag-comment is tracked by #52, ${why}: file a new`, "u");
  assert.throws(() => apply(t, refused, [trackedOn(52), TRACK]), message);
  assert.equal(writes(refused), 0);
});

// E3: the build queue skips an issue that a newer issue replaces until that one is delivered.
test("E3: a combined issue that an open issue replaces gets no comment, and the record goes to a new one", (t) => {
  const replaced = { ...COMBINED, openIssues: { "o/r": [{ number: 61, body: supersedes([52]) }] } };
  const gh = github(replaced);
  const written = apply(t, gh, [FILE, TRACK]);
  assert.deepEqual(written.filed, [{ key: "retry-flag-comment", issue: 40 }]);
  assert.deepEqual(commentsOn(gh, 52), []);
  assert.match(bodyOf(gh), /<!-- pbi-discovery 12\/100\/0 -->/u);
  const onReplaced = () => apply(t, github(replaced), [trackedOn(52), TRACK]);
  assert.throws(onReplaced, /is tracked by #52, a combined housekeeping/u);
  // An open issue that names another one leaves it open, so a filing is refused as before.
  const other = github({ ...COMBINED, openIssues: { "o/r": [{ number: 61, body: supersedes([44]) }] } });
  assert.throws(() => apply(t, other, [FILE, TRACK]), /files a housekeeping issue while #52 is open/u);
});

// E4: a correction posted after the split was never seen by refinement, so it
// is lost when the split issue closes.
test("E4: a correction left on a split combined issue is listed in the new one, and says where from", (t) => {
  const left = { outcome: "track", issue: 52, reason: "added to the combined issue", run: "old", sha: "s" };
  const item = "- The smoke check names a removed flag (src/s.ts:3).";
  const comments = {
    15: [recordComment(200, 15, [record("C"), { ...record("E"), decision: left }])],
    52: [
      trackedComment(800, ["9/9/0"], "- Added before the split."),
      splitComment(900),
      trackedComment(901, ["15/200/1"], item),
    ],
  };
  const gh = github({ ...COMBINED, comments });
  const written = apply(t, gh, [FILE, TRACK]);
  assert.deepEqual(written.filed, [{ key: "retry-flag-comment", issue: 40 }]);
  const body = bodyOf(gh);
  assert.match(body, /- src\/a\.ts:1 names --retries, which cli\.ts no longer parses\./u, "the new item");
  const moved = "Moved from #52, which was split before these corrections were added to it:";
  assert.ok(body.includes(`\n${moved}\n\n${item}\n`), "the earlier one, and the issue it came from");
  assert.match(body, /<!-- pbi-discovery 15\/200\/1 -->/u);
  assert.doesNotMatch(body, /Added before the split/u, "the issues made from the split already cover it");
  assert.deepEqual(commentsOn(gh, 52), []);
  // Keeps: a record already decided is not decided again.
  assert.deepEqual(discoveriesOf(gh.comment(200)).data.records[1].decision, left);
});

test("a correction already listed in an issue this token filed is not moved into the next one", (t) => {
  const comments = { 52: [splitComment(900), trackedComment(901, ["15/200/1"], "- Left after the split.")] };
  const listed = { number: 33, body: "<!-- pbi-discovery 15/200/1 -->\n## Idea\n\nAn earlier combined issue." };
  const gh = github({ ...COMBINED, comments, earlier: [listed] });
  apply(t, gh, [FILE, TRACK]);
  assert.equal(gh.count("issue create"), 1);
  assert.doesNotMatch(bodyOf(gh), /Left after the split|Moved from/u);
});

// A run files one combined issue, and a later run tracks records on it as
// comments, so a correction that does not fit its body can only be delivered as one.
test("E4: a correction too long for the new body becomes a comment on it, and the later ones are listed", (t) => {
  const long = `- ${"A long correction. ".repeat(210)}`;
  const comments = {
    15: [recordComment(200, 15, [record("C"), record("E"), record("F")])],
    52: [
      splitComment(900),
      trackedComment(901, ["15/200/0"], long),
      trackedComment(902, ["15/200/1"], "- A short one."),
    ],
  };
  const gh = github({ ...COMBINED, comments });
  const written = apply(t, gh, [FILE, TRACK]);
  assert.deepEqual(written.filed, [{ key: "retry-flag-comment", issue: 40 }]);
  const body = bodyOf(gh);
  assert.ok(body.length <= COMBINED_BODY_LIMIT, `the body is ${body.length} characters`);
  assert.ok(body.includes("\n- A short one.\n"), "a later correction that fits is listed");
  assert.doesNotMatch(body, /A long correction/u);
  const [comment, ...more] = commentsOn(gh, 40);
  assert.equal(more.length, 0, "one comment, for the one that did not fit");
  const opening = "<!-- pbi-discovery 15/200/0 -->\n- A long correction.";
  assert.ok(comment.body.startsWith(opening), comment.body.slice(0, 80));
  const note = "Moved from #52, which was split before this correction was added to it;";
  assert.ok(comment.body.endsWith(`\n${note} added by pbi-discovery-queue run \`d1\`.`));
  assert.deepEqual(commentsOn(gh, 52), [], "nothing is posted on the split issue");
  assert.equal(correctionOf({ author_association: "OWNER", body: comment.body }).text, long.slice(2).trim());
});

test("a rerun after the new issue was filed comments the correction that did not fit once", (t) => {
  const long = `- ${"A long correction. ".repeat(210)}`;
  const comments = { 52: [splitComment(900), trackedComment(901, ["15/200/0"], long)] };
  const first = github({ ...COMBINED, comments });
  apply(t, first, [FILE, TRACK]);
  const made = { number: 40, body: bodyOf(first) };
  const posted = commentsOn(first, 40).map(({ body }, id) => ({ id: 700 + id, author_association: "OWNER", body }));
  const again = github({ ...COMBINED, comments: { ...comments, 40: posted }, earlier: [made] });
  apply(t, again, [FILE, TRACK]);
  assert.equal(again.count("issue create"), 0, "the issue is found, not filed twice");
  assert.equal(commentsOn(again, 40).length, 0, "the comment is already there");
  const lost = github({ ...COMBINED, comments, earlier: [made] });
  apply(t, lost, [FILE, TRACK]);
  assert.equal(commentsOn(lost, 40).length, 1, "a pass that stopped before commenting posts it now");
});

// Keeps: a run still files at most one housekeeping issue in a repository, and
// an open combined issue that is still built takes the records as comments.
test("a combined issue that is neither split nor replaced is still the one a run adds records to", (t) => {
  const gh = github({ ...COMBINED, openIssues: { "o/r": [{ number: 61, body: "Idea.\n\nNo supersedes record." }] } });
  assert.throws(() => apply(t, gh, [FILE, TRACK]), /nothing was written: retry-flag-comment files a housekeeping/u);
  const written = apply(t, gh, [trackedOn(52), TRACK]);
  assert.deepEqual(written.tracked.map(({ issue }) => issue), [52, 20]);
  assert.equal(commentsOn(gh, 52).length, 1);
  assert.equal(gh.count("issue create"), 0);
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
  const written = apply(t, gh, [SHORT, { ...DROP, key: "dropped", refs: ["12/100/0"] }, { ...DROP, key: "fixed-at-base", refs: ["15/200/0"] }]);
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
