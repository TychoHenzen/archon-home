import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ALERT_AFTER_MS, ALERT_WORKFLOW, alerted, alertText, heldBackSince, idleAlert } from "./idle.mjs";

const REPO = "o/r";
const QUEUE = "pbi-build-queue";
const REASON = "Todo roots wait while #5 is in flight on codex/5-boxes with no pull request. #5 waits because issue #5 is closed without a verified merged delivery";
const STUCK = "The workflow stopped trying this issue after it stopped twice: Step build of the build queue's run failed on #5: it timed out.";
const HOLDING = { issue: 5, title: "Sort the boxes", branch: "codex/5-boxes", park: { blocked: STUCK, unblocksWhen: "Someone deletes this comment." }, others: [] };
const HELD = { state: "idle", issue: null, reason: REASON, waiting: 9, holding: HOLDING };
const NOTHING = { state: "idle", issue: null, reason: "no root waits for the build queue" };
const NOW = Date.parse("2026-12-07T08:00:00.000Z");
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60 * 1000).toISOString();

// One build tick, `minutesAgo` old, with the pick it saved.
const tick = (minutesAgo, pick, more = {}) => ({
  id: `run-${minutesAgo}`,
  workflow_name: QUEUE,
  status: "completed",
  started_at: at(minutesAgo),
  pick,
  ...more,
});
const read = (run) => run.pick ?? null;

test("the hold began with the oldest tick of the unbroken row that held ready work back", () => {
  const runs = [tick(30, HELD), tick(60, HELD), tick(90, HELD), tick(120, { state: "picked", issue: 4, reason: "Todo" }), tick(150, HELD)];
  assert.equal(heldBackSince(runs, QUEUE, read), at(90));
  // A tick with nothing to do ends the row as a picked root does.
  assert.equal(heldBackSince([tick(30, HELD), tick(60, NOTHING), tick(90, HELD)], QUEUE, read), at(30));
  assert.equal(heldBackSince([tick(30, NOTHING), tick(60, HELD)], QUEUE, read), null);
  assert.equal(heldBackSince([], QUEUE, read), null);
});

test("runs that say nothing about the queue's work neither break the row nor count in it", () => {
  const runs = [
    tick(10, null, { status: "running" }),
    tick(30, HELD),
    tick(40, { state: "preview", issue: 6, reason: "Todo" }),
    tick(50, { state: "busy", issue: null, reason: "pbi-build-queue is already running (x)" }),
    tick(55, null, { status: "failed" }),
    tick(58, null),
    { ...tick(59, { state: "picked", issue: 7, reason: "ready" }), workflow_name: "pbi-merge-queue" },
    tick(60, HELD),
  ];
  assert.equal(heldBackSince(runs, QUEUE, read), at(60));
});

test("a run that took a root and then failed still started work, so it ends the row", () => {
  const taken = { state: "picked", issue: 7, reason: "Todo" };
  const runs = [tick(30, HELD), tick(60, HELD), tick(90, taken, { status: "failed" }), tick(120, HELD)];
  assert.equal(heldBackSince(runs, QUEUE, read), at(60));
  // One that held work back and failed after its pick is part of the row.
  assert.equal(heldBackSince([tick(30, HELD), tick(60, HELD, { status: "cancelled" }), tick(90, HELD)], QUEUE, read), at(90));
});

// The row starts at the oldest holding run's pick, and a pick.json from before
// picks were timed counts from the run's start.
test("the row starts at the pick of the oldest run that held work back", () => {
  assert.equal(heldBackSince([tick(30, HELD), tick(60, HELD)], QUEUE, read), at(60));
  assert.equal(heldBackSince([tick(30, { ...HELD, at: at(20) })], QUEUE, read), at(20));
});

// A run started before #85 took roots until a pick found none, and stays in
// Archon's recent runs for hours after #85 merges. The 200-minute run below
// worked #4 until its last pick, 70 minutes ago, held work back, so the row
// starts at that pick, and the runs before it do not count.
test("a pre-#85 run that held work back after its roots starts the row", () => {
  const after = { ...HELD, at: at(70), earlier: [4] };
  const latest = tick(30, { ...HELD, at: at(25) });
  const runs = [latest, tick(200, after), tick(230, HELD)];
  assert.equal(heldBackSince(runs, QUEUE, read), at(70));
});

test("the owner has the alert while one waits to be seen, or once one started after the hold began", () => {
  const alert = (status, minutesAgo, inputs = { repository: REPO, queue: "build" }) => ({
    id: `alert-${minutesAgo}`,
    workflow_name: ALERT_WORKFLOW,
    status,
    started_at: at(minutesAgo),
    metadata: { inputs },
  });
  const of = { repository: REPO, queue: "build" };
  assert.equal(alerted([alert("paused", 600)], of, at(120)), true);
  assert.equal(alerted([alert("completed", 60)], of, at(120)), true);
  // One the owner saw before this hold began is about an earlier hold.
  assert.equal(alerted([alert("completed", 600)], of, at(120)), false);
  // One that failed or was cancelled reached nobody.
  assert.equal(alerted([alert("failed", 60), alert("cancelled", 30)], of, at(120)), false);
  assert.equal(alerted([alert("paused", 60, { repository: "o/other", queue: "build" })], of, at(120)), false);
  assert.equal(alerted([alert("paused", 60, { repository: REPO, queue: "merge" })], of, at(120)), false);
  assert.equal(alerted([tick(60, HELD)], of, at(120)), false);
});

// Archon stubbed: `recent` is its latest runs and `live` its status listing.
function deps(recent, live = []) {
  const started = [];
  return {
    started,
    main: (cwd) => `${cwd}/main`,
    recent: () => recent,
    runs: () => live,
    read,
    now: () => NOW,
    start: (workflow, inputs, folder) => started.push({ workflow, inputs, folder }),
  };
}
const TICK = { queue: "build", workflow: QUEUE, repository: REPO, picked: HELD, cwd: "/wt" };

test("a tick that held ready work back for two hours starts one alert in the main checkout", () => {
  assert.equal(ALERT_AFTER_MS, 120 * 60 * 1000);
  const stub = deps([tick(30, HELD), tick(60, HELD), tick(90, HELD), tick(120, HELD), tick(150, NOTHING)]);
  const message = idleAlert(TICK, stub);
  assert.equal(
    message,
    "The build queue of o/r has started no new issue for 2 hours. 9 Todo issues wait behind #5 (Sort the boxes), which is half built and stopped.\n\n" +
      "The workflow tried #5 again after it stopped, it stopped again, and the workflow no longer retries it. " +
      "It recorded the last stop as: \"Step build of the build queue's run failed on #5: it timed out.\"\n\n" +
      "To get the queue moving, fix what stopped #5 and delete the workflow's hold comment on https://github.com/o/r/issues/5. " +
      "The next build run then continues #5, and the waiting issues start after it. " +
      "If #5 should not be built at all, close it and the queue moves on without it.\n\n" +
      "This alert changes nothing by itself. Mark it as seen once you have looked; it comes back after a few hours if the queue is still held.",
  );
  // The pick's status line, which wraps the same stop in three scripts' wording, is not quoted.
  assert.doesNotMatch(message, /in flight|is parked|unblocks when/u);
  assert.deepEqual(stub.started, [
    { workflow: ALERT_WORKFLOW, inputs: ["repository=o/r", "queue=build", `message=${message}`], folder: "/wt/main" },
  ]);
});

test("no alert starts for a short hold, a tick that held nothing back, or an alert the owner already has", () => {
  const short = deps([tick(30, HELD), tick(60, HELD), tick(90, HELD), tick(119, HELD)]);
  assert.equal(idleAlert(TICK, short), "");

  const long = [tick(30, HELD), tick(60, HELD), tick(90, HELD), tick(120, HELD)];
  for (const picked of [NOTHING, { state: "picked", issue: 6, reason: "Todo" }, { state: "busy", issue: null, reason: "x" }]) {
    assert.equal(idleAlert({ ...TICK, picked }, deps(long)), "");
  }

  const alert = { id: "a", workflow_name: ALERT_WORKFLOW, started_at: at(600), metadata: { inputs: { repository: REPO, queue: "build" } } };
  // One still waiting has dropped out of the latest runs, and only the status listing shows it.
  const waiting = deps(long, [{ ...alert, status: "paused" }]);
  const seen = deps([{ ...alert, status: "completed", started_at: at(45) }, ...long]);
  assert.equal(idleAlert(TICK, waiting), "");
  assert.equal(idleAlert(TICK, seen), "");
  assert.deepEqual([...short.started, ...waiting.started, ...seen.started], []);
});

test("the alert says how long, how many and why", () => {
  const facts = { repository: REPO, queue: "build", waiting: 3, since: at(15 * 60 + 20), now: NOW, reason: "Because." };
  // The console shows the first paragraph as the headline, so the reason and the closing lines are paragraphs of their own.
  const [headline, why, closing] = alertText(facts).split("\n\n");
  assert.equal(headline, "The build queue of o/r has started no new issue for 15 hours. 3 Todo issues are ready for it.");
  assert.equal(why, 'The queue\'s own status line reads: "Because."');
  assert.match(closing, /^This alert changes nothing by itself\. /u);
});

test("the alert says why the issue in front stopped and what releases it, for each kind of stop", () => {
  const facts = { repository: REPO, queue: "build", waiting: 1, since: at(60), now: NOW, reason: "Because." };
  const told = (park, more = {}) =>
    alertText({ ...facts, holding: { issue: 7, title: "", branch: "codex/7-x", park, others: [], ...more } }).split("\n\n");
  const long = `${"A long title ".repeat(8)}end`;
  const [headline] = told(null, { title: long, others: [8, 9] });
  assert.equal(
    headline,
    "The build queue of o/r has started no new issue for 1 hour. 1 Todo issue waits behind " +
      "#7 (A long title A long title A long title A long title A long title A...), which is half built and stopped. #8 and #9 are half built too.",
  );
  const [, bare, look] = told(null);
  assert.equal(bare, '#7 has a pushed branch (codex/7-x) with no pull request, and no comment on the issue says why it stopped. The queue\'s own status line reads: "Because."');
  assert.match(look, /^Look at https:\/\/github\.com\/o\/r\/issues\/7 /u);

  const held = "The workflow held this issue without asking anyone and tries it again on the next run: it timed out";
  assert.match(told({ blocked: held, unblocksWhen: "x" })[1], /tries it again on the next build run.* It recorded the stop as: "it timed out"$/u);
  assert.match(told({ blocked: held, unblocksWhen: "x" })[2], /^Nothing is needed from you yet\. /u);

  const asked = told({ blocked: "The workflow is waiting for your answer to this question: Which box?", unblocksWhen: "x" });
  assert.equal(asked[1], '#7 waits for your answer to this question: "Which box?"');
  assert.match(asked[2], /^Your answer releases #7\. /u);

  const waits = told({ blocked: "The workflow waits for #3 to close: it needs the boxes", unblocksWhen: "x" });
  assert.equal(waits[1], "#7 waits for #3 to close.");
  assert.match(waits[2], /^The build queue releases #7 on its next run after #3 closes\. /u);

  const other = told({ blocked: "Held by hand.", unblocksWhen: "The owner says so." });
  assert.deepEqual(other.slice(1, 3), [
    '#7 is parked with this note: "Held by hand."',
    'The note says what releases it: "The owner says so." If #7 should not be built at all, close it and the queue moves on without it.',
  ]);
});

test("the text command hands pbi-queue-alert its message, and fails without one", () => {
  const cli = fileURLToPath(new URL("./idle.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, "text", ...args], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(run("--message=The build queue waits.").stdout), { text: "The build queue waits." });
  const empty = run("--message=");
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /pbi-queue-alert was started without a message/u);
});
