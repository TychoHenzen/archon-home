import assert from "node:assert/strict";
import { test } from "node:test";
import { combinedIssues, correctionOf, housekeepingSummary, movedFrom, openHousekeeping } from "./housekeeping.mjs";
import { splitComment, supersedes, trackedComment } from "./testing/comments.mjs";
import { fakeGitHub } from "./testing/github.mjs";

// The build queue skips an issue that was split and one that another open
// issue replaces, so a run adds no record to either (design decision 3 of
// archon-home#148). A combined issue that is merely in Todo or In Progress is
// still built, so its Status never counts.
test("a combined issue that was split or is replaced is held, and every other one is open", () => {
  const gh = fakeGitHub({
    housekeeping: { "o/r": [70, 61, 52, 45] },
    comments: { 52: [splitComment(900)] },
    openIssues: { "o/r": [{ number: 80, body: supersedes([61]) }, { number: 81, body: "Idea.\n\nNo record." }] },
  });
  assert.deepEqual(openHousekeeping(gh.run, "o/r"), [45, 70]);
  assert.deepEqual(combinedIssues(gh.run, "o/r").held.map(({ number }) => number), [52, 61]);
  assert.deepEqual(housekeepingSummary(gh.run, "o/r"), { repository: "o/r", open: 45, held: [52, 61] });
});

test("a repository with no combined issue, or only held ones, has none to add records to", () => {
  assert.deepEqual(housekeepingSummary(fakeGitHub().run, "o/r"), { repository: "o/r", open: null, held: [] });
  const gh = fakeGitHub({ housekeeping: { "o/r": [52] }, comments: { 52: [splitComment(900)] } });
  assert.deepEqual(housekeepingSummary(gh.run, "o/r"), { repository: "o/r", open: null, held: [52] });
  const others = gh.count("issue list --repo o/r --state open --limit 500");
  assert.equal(others, 0, "a split issue needs no read of the other open issues");
});

test("the corrections left on a split issue are the ones this queue posted after its split comment", () => {
  const comments = {
    52: [
      trackedComment(800, ["9/9/0"], "- Added before the split, which refinement saw."),
      splitComment(900),
      trackedComment(901, ["15/200/1"], "- The smoke check names a removed flag\n  (src/s.ts:3)."),
      { ...trackedComment(902, ["15/200/9"], "- A stranger's text."), author_association: "NONE" },
      { id: 903, author_association: "OWNER", body: "A person's note with no marker." },
      trackedComment(904, ["15/200/2", "15/200/3"], "- Two records, one item."),
    ],
  };
  const gh = fakeGitHub({ housekeeping: { "o/r": [52] }, comments });
  const [held] = combinedIssues(gh.run, "o/r").held;
  assert.deepEqual(held.moved, [
    { refs: ["15/200/1"], text: "The smoke check names a removed flag (src/s.ts:3).", from: 52 },
    { refs: ["15/200/2", "15/200/3"], text: "Two records, one item.", from: 52 },
  ]);
});

test("a replaced issue that was not split has no point in its comments after which to move corrections", () => {
  const gh = fakeGitHub({
    housekeeping: { "o/r": [61] },
    comments: { 61: [trackedComment(800, ["9/9/0"], "- An item.")] },
    openIssues: { "o/r": [{ number: 80, body: supersedes([61]) }] },
  });
  const [held] = combinedIssues(gh.run, "o/r").held;
  assert.deepEqual([held.number, held.moved], [61, []]);
});

test("a correction is the text of a tracked comment without its markers and its source line", () => {
  assert.deepEqual(correctionOf(trackedComment(1, ["1/2/3"], "Plain text.")), { refs: ["1/2/3"], text: "Plain text." });
  const owner = (body) => ({ author_association: "OWNER", body });
  assert.equal(correctionOf(owner("<!-- pbi-discovery 1/2/3 -->")), null, "a marker with no text");
  assert.equal(correctionOf(owner("Text with no marker.")), null);
});

test("a correction moved to a new combined issue reads as the same correction there", () => {
  const body = ["<!-- pbi-discovery 15/200/1 -->", "- A correction.", "", movedFrom(52, "d1")].join("\n");
  assert.deepEqual(correctionOf({ author_association: "OWNER", body }), { refs: ["15/200/1"], text: "A correction." });
});
