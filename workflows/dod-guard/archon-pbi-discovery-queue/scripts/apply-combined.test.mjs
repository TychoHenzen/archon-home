import assert from "node:assert/strict";
import { test } from "node:test";
import { discoveriesOf } from "../../archon-pbi/scripts/discoveries.mjs";
import { COMBINED_BODY_LIMIT } from "./decisions.mjs";
import { correctionOf } from "./housekeeping.mjs";
import { record, recordComment, splitComment, supersedes, trackedComment } from "./testing/comments.mjs";
import { FILE, TRACK, WIDE } from "./testing/decisions.mjs";
import { fakeGitHub } from "./testing/github.mjs";
import {
  apply,
  bodyOf,
  COMBINED,
  COMBINED_40,
  commentsOn,
  github,
  trackedOn,
  writes,
} from "./testing/apply.mjs";

// The combined housekeeping issue (archon-home#148).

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
