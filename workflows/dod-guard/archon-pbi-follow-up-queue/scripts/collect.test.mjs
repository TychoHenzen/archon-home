import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classify } from "../../archon-pbi/scripts/queue.mjs";
import { followUpBody } from "../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { issue, item, REPO } from "../../archon-pbi/scripts/testing/fake-project.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { daysSince, followUpGroups, gather } from "./collect.mjs";
import { ASKED } from "./texts.mjs";
import { comment, fakeGitHub } from "./testing/github.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

const NOW = Date.parse("2026-12-12T12:00:00Z");

// Follow-up 7 follows #200, follow-up 8 follows #201, and root 1 is an
// ordinary Backlog issue, all on one Project.
function board(extra = {}) {
  return classify({
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-12",
    items: [item(1, "Backlog"), item(7, "Backlog"), item(8, "Todo")],
    issues: [
      issue(1),
      issue(7, { body: followUpBody({ first: "Follow-up of #200: the fix." }), ...extra[7] }),
      issue(8, { body: followUpBody({ first: "Follow-up of #201: the other fix." }), ...extra[8] }),
    ],
    pullRequests: [],
    branches: [],
  });
}

const closed = (closedAt) => ({ state: "CLOSED", closedAt });

test("the follow-ups are the open roots that say they follow an issue, oldest first", () => {
  assert.deepEqual(followUpGroups(board()).map(({ rootIssueNumber }) => rootIssueNumber), [7, 8]);
});

test("daysSince counts whole days from the followed issue's closing", () => {
  assert.equal(daysSince("2026-12-12T11:00:00Z", NOW), 0);
  assert.equal(daysSince("2026-12-11T12:00:00Z", NOW), 1);
  assert.equal(daysSince("2026-11-28T12:00:00Z", NOW), 14);
  assert.equal(daysSince("2026-12-13T12:00:00Z", NOW), 0, "a closing in the future is not negative");
});

test("E4: a follow-up is due once the issue it follows has closed, and not before", () => {
  const github = fakeGitHub({ followed: { "o/r#200": closed("2026-12-11T12:00:00Z"), "o/r#201": { state: "OPEN", closedAt: null } } });
  const { due, waiting } = gather(github.run, { repository: "o/r", classified: board(), now: NOW });
  assert.deepEqual(due.map(({ issue: number, follows, days }) => [number, follows, days]), [[7, "#200", 1]]);
  assert.equal(due[0].command, "node workflows/dod-guard/archon-daily-review/scripts/review.mjs collect");
  assert.deepEqual(waiting, ["#8 waits for #201 to close"]);
});

test("a follow-up of an issue in another repository reads that repository's issue", () => {
  const classified = board({ 7: { body: followUpBody({ first: "Follow-up of o/other#141: the fix merged there." }) } });
  const github = fakeGitHub({ followed: { "o/other#141": closed("2026-12-01T12:00:00Z"), "o/r#201": { state: "OPEN", closedAt: null } } });
  const { due } = gather(github.run, { repository: "o/r", classified, now: NOW });
  assert.deepEqual(due.map(({ follows, followedIn, days }) => [follows, followedIn, days]), [["o/other#141", "o/other", 11]]);
});

test("Keeps: a follow-up the queue already asked the owner about is not checked again", () => {
  const asked = comment(50, `${ASKED.heading}\n\n${ASKED.marker}\n\nThe output showed the result missed.`);
  const github = fakeGitHub({
    followed: { "o/r#200": closed("2026-12-01T12:00:00Z"), "o/r#201": closed("2026-12-01T12:00:00Z") },
    comments: { 7: [asked], 8: [comment(51, `A stranger quotes ${ASKED.marker}`, "NONE")] },
  });
  const { due, waiting } = gather(github.run, { repository: "o/r", classified: board(), now: NOW });
  assert.deepEqual(due.map(({ issue: number }) => number), [8], "a comment that only quotes the marker is no record");
  assert.deepEqual(waiting, ["#7 already asked the owner"]);
});

test("a follow-up held on a question to the owner waits for the answer", () => {
  const park = { id: 60, body: renderParkedRecord({ blocked: "Waits on the owner", unblocksWhen: "the owner answers" }), author_association: "OWNER" };
  const github = fakeGitHub({
    followed: { "o/r#200": closed("2026-12-01T12:00:00Z"), "o/r#201": { state: "OPEN", closedAt: null } },
    comments: { 7: [park] },
  });
  const { due, waiting } = gather(github.run, { repository: "o/r", classified: board(), now: NOW });
  assert.deepEqual(due, []);
  assert.deepEqual(waiting, ["#7 is held on a question to the owner", "#8 waits for #201 to close"]);
});

test("collect wants --limit and --ask-after-days as whole numbers above 0", (t) => {
  const cwd = scratch(t);
  const script = fileURLToPath(new URL("./check.mjs", import.meta.url));
  const collect = (...args) => spawnSync(process.execPath, [script, "collect", "--repository=o/r", `--dir=${cwd}`, ...args], { cwd, encoding: "utf8" });
  assert.match(collect().stderr, /--ask-after-days must be a whole number above 0, not undefined/u);
  assert.match(collect("--ask-after-days=0").stderr, /--ask-after-days must be a whole number above 0, not 0/u);
  assert.match(collect("--ask-after-days=14", "--limit=0").stderr, /--limit must be a whole number above 0, not 0/u);
});
