// #135: a hold's reason, which says what the next run should try, reaches the
// first stage that works on the issue after reask releases the hold, as that
// stage's direction, whichever queue runs it (testing/retry-run.mjs). The
// stage commands already follow their direction, so none reads comments.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerBody, retryNote } from "./ask.mjs";
import { assess } from "./assess.mjs";
import { followed } from "./pending.mjs";
import { pendingRetry } from "./retry.mjs";
import { fakeIssue, LOGIN, parksOn, post } from "./testing/fake-issue.mjs";
import {
  DIRECTION,
  ISSUE,
  REASON,
  STALE,
  act,
  release,
  repository,
  retryNotes,
  route,
  scratch,
  stopped,
} from "./testing/retry-run.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) =>
  readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");

// A stage stops on #50, the resolver holds it quietly, and the next run's
// reask releases the hold. Returns the hub with the "Trying again" note on it.
function retried(t, owner, reason = REASON) {
  const hub = fakeIssue();
  const held = act(hub, stopped(t, owner, reason));
  assert.deepEqual([held.parked, held.asked], [true, false]);
  assert.deepEqual(release(hub).retried, [ISSUE]);
  assert.equal(retryNotes(hub).length, 1);
  return hub;
}

test("E1: a build started after a retry has the hold's reason as its direction", (t) => {
  const hub = retried(t, "next-ticket");
  const first = route(hub, scratch(t), "build");
  assert.equal(first.action, "next-ticket");
  assert.equal(first.note, DIRECTION);
  assert.ok(first.retry_note > 0);

  const used = "settle marks the note used once the step is recorded";
  assert.equal(followed(repository, first, hub.gh), "", used);
  const second = route(hub, scratch(t), "build");
  const after = [second.action, second.note, second.retry_note];
  assert.deepEqual(after, ["next-ticket", "", 0], "a later step gets none");
  assert.equal(retryNotes(hub).length, 1, "the note stays for the owner");
});

test("E2: an In Progress issue's first stage after a retry is chosen by the assessment session, with the reason as its direction", (t) => {
  const hub = retried(t, "fix-pr-review");
  const first = route(hub, scratch(t), "merge");
  assert.equal(first.action, "assess");
  assert.equal(first.note, DIRECTION);
  assert.ok(first.retry_note > 0);

  const gh = () => {
    throw new Error("assess read GitHub");
  };
  const inputs = { repository, issue: String(ISSUE), build: first.build };
  const asked = { ...inputs, answer: "0", "follow-up": "0" };
  const chosen = assess({ ...asked, "retry-note": String(first.retry_note) }, gh);
  assert.equal(chosen.by, "session", "a scripted pick never reads a direction");
  assert.match(chosen.reason, /the retry note in comment \d+ directs this step/u);

  assert.equal(followed(repository, first, hub.gh), "");
  const second = route(hub, scratch(t), "merge");
  assert.deepEqual([second.note, second.retry_note], ["", 0]);
});

test("E2: the step hands the session's pick the same direction", () => {
  const step = read("archon-pbi-step/pbi-step.yaml");
  // route's retry note is assigned to a variable, which the flag quotes.
  const assessRead = nodeOf(step, "assess-read");
  assert.match(assessRead, /\n\s+retry_note=\$route\.output\.retry_note\n/u);
  assert.ok(assessRead.includes('--retry-note="$retry_note"'));
  assert.ok(nodeOf(step, "assess-session").includes('note: "$route.output.note"'));
  const base = /const base = \{[^}]*retry_note: 0[^}]*\.\.\.routed \}/u;
  assert.match(nodeOf(step, "pick"), base, "pick keeps the note the route made");
  for (const id of ["route", "pick"]) {
    assert.match(nodeOf(step, id), /retry_note: \{ type: integer \}/u, id);
  }
});

test("E3: a refinement started after a retry has the hold's reason as its direction", (t) => {
  const hub = retried(t, "refine");
  const first = route(hub, scratch(t), "refine");
  assert.equal(first.action, "refine");
  assert.equal(first.note, DIRECTION);
  assert.ok(first.retry_note > 0);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t), "refine").note, "");
});

// Every stage a retried root can run that follows a direction: the node that
// starts it and the command it reads. A review's planner, the render check
// and the scripted merge take no direction of their own.
const STAGES = {
  refine: "refine",
  "refine-spec": "refine-spec",
  start: "next-ticket-start",
  finish: "next-ticket-finish",
  implement: "implement",
  "build-submit": "submit",
  submit: "submit",
  fix: "fix",
  complete: "complete",
  triage: "triage",
  repair: "repair",
  example: "",
};

function nodeOf(text, id) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  const isNode = (line, at) => at > start && /^\s*- id: /u.test(line);
  const next = lines.findIndex(isNode);
  return lines.slice(start, next === -1 ? undefined : next).join("\n");
}

test("every stage a retried root can run gets the direction the route carries", () => {
  const step = read("archon-pbi-step/pbi-step.yaml");
  for (const [id, command] of Object.entries(STAGES)) {
    assert.ok(nodeOf(step, id).includes('note: "$pick.output.note"'), id);
    if (command) {
      const text = read(`archon-pbi-step/commands/${command}.md`);
      assert.match(text, /Direction for this step[^$]*\$INPUTS\.note/u, command);
    }
  }
  const tdd = read("archon-pbi-tdd-example/pbi-tdd-example.yaml");
  assert.match(nodeOf(tdd, "tester"), /note: "\$INPUTS\.note"/u);
});

test("Keeps: the hold comment stays short, and the note quotes the whole reason", (t) => {
  const words = Array.from({ length: 120 }, (_, at) => `step${at}`);
  const reason = `Merge main first. ${words.join(" ")} Then rerun the check.`;
  const hub = fakeIssue();
  act(hub, stopped(t, "next-ticket", reason));
  const [park] = parksOn(hub);
  assert.ok(park.blocked.length < 500, `${park.blocked.length} characters`);
  assert.ok(!park.blocked.includes("Then rerun the check."));
  release(hub);
  assert.ok(retryNotes(hub)[0].body.includes(reason));
  const first = route(hub, scratch(t), "build");
  assert.equal(first.note, `${STALE} The hold's reason: ${reason}`);
});

test("Keeps: a first quiet hold is released once and asks no one, a second stop stays held", (t) => {
  const hub = retried(t, "next-ticket");
  assert.deepEqual(parksOn(hub), [], "the first hold came off");
  assert.deepEqual(hub.asked, [], "no question was put to the owner");

  const first = route(hub, scratch(t), "build");
  assert.equal(followed(repository, first, hub.gh), "");
  assert.match(retryNotes(hub)[0].body, /<!-- pbi-retry state=used -->/u);

  const again = act(hub, stopped(t, "next-ticket"));
  assert.deepEqual([again.parked, again.asked], [true, false]);
  const [park] = parksOn(hub);
  assert.match(park.blocked, /^The workflow stopped trying this issue/u);
  const swept = release(hub);
  assert.deepEqual([swept.stuck, swept.retried], [[ISSUE], []]);
  assert.deepEqual(hub.asked, []);
  assert.equal(parksOn(hub).length, 1, "the issue stays held");
});

test("Keeps: the owner's answer comes before the hold's reason", (t) => {
  const hub = retried(t, "next-ticket");
  post(hub, answerBody("Keep the old parser?", "No, drop it."));
  const first = route(hub, scratch(t), "build");
  const asked = "The workflow asked the owner: Keep the old parser? ";
  const answered = "The owner answered: No, drop it. ";
  assert.equal(first.note, `${asked}${answered}${DIRECTION}`);
  assert.ok(first.answer > 0 && first.retry_note > 0);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t), "build").note, "");
});

test("a retry note with no reason has nothing to hand on", () => {
  assert.match(retryNote(""), /<!-- pbi-retry state=used -->/u);
  assert.match(retryNote(REASON), /<!-- pbi-retry state=pending -->/u);
  const comments = [{ id: 7, login: LOGIN, body: retryNote("") }];
  assert.equal(pendingRetry(comments, LOGIN, ISSUE), null);
});

test("a retry after a timeout hands the reason on too, and still spends no retry", (t) => {
  const reason = "The check timed out after 1200000ms. Rerun it with a smaller sample.";
  const hub = retried(t, "next-ticket", reason);
  const [note] = retryNotes(hub);
  assert.ok(note.body.includes("<!-- pbi-hold timed out -->"));
  assert.ok(!note.body.includes("<!-- pbi-hold retried -->"), "a timeout keeps the one retry");
  const first = route(hub, scratch(t), "build");
  assert.equal(first.note, `${STALE} The hold's reason: ${reason}`);
  assert.equal(followed(repository, first, hub.gh), "");
  assert.equal(route(hub, scratch(t), "build").note, "");
});

test("only the workflow's own note counts, and a newer one replaces an older", () => {
  const body = retryNote(REASON);
  const own = { id: 7, login: LOGIN, body };
  const stranger = { id: 8, login: "someone-else", body: retryNote("Do X.") };
  assert.equal(pendingRetry([stranger], LOGIN, ISSUE), null);
  assert.equal(pendingRetry([own, stranger], LOGIN, ISSUE)?.id, 7);

  const newer = { id: 9, login: LOGIN, body: retryNote("Do Y instead.") };
  assert.equal(pendingRetry([own, newer], LOGIN, ISSUE)?.id, 9);
  const used = { ...newer, body: newer.body.replace("pending", "used") };
  assert.equal(pendingRetry([own, used], LOGIN, ISSUE), null);
});

test("a note from before the state marker existed is left alone", () => {
  const old = retryNote(REASON).replace(/<!-- pbi-retry state=\w+ -->\n\n/u, "");
  assert.ok(!old.includes("pbi-retry"));
  assert.ok(old.includes("<!-- pbi-hold retried -->"));
  assert.equal(pendingRetry([{ id: 7, login: LOGIN, body: old }], LOGIN, ISSUE), null);
});
