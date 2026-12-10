import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adviceAfter,
  adviceBody,
  answerBody,
  askedIssues,
  askGh,
  askOwner,
  awaitedOf,
  clipped,
  heldPark,
  holdIssue,
  holdOf,
  liveRuns,
  pendingAnswer,
  readAnswer,
  refTarget,
  runsOf,
  startedRun,
  statusOf,
  stuckPark,
  usedBody,
  waitingPark,
  waitPark,
} from "./ask.mjs";

// The owner asked on 2026-11-27 that a stop the workflow cannot remove never
// becomes a question: it is held, tried once more, then left stuck.
test("holdIssue holds quietly the first time and leaves the issue stuck once its retry is spent", () => {
  const parked = [];
  const deps = (retried) => ({
    retried: () => {
      if (retried instanceof Error) {
        throw retried;
      }
      return retried;
    },
    park: (args) => {
      parked.push(args);
      return { ok: true, problem: null, parked: [args] };
    },
  });
  const hold = (retried) => holdIssue({ repository: "o/r", issue: 5, reason: "review-pr stopped: 502" }, deps(retried));
  assert.equal(hold(false).ok, true);
  assert.equal(hold(true).ok, true);
  assert.equal(hold(new Error("gh api failed")).ok, true);
  assert.deepEqual(
    parked.map(({ action, blocked }) => [action, holdOf(blocked)]),
    [
      ["park", { stuck: false, reason: "review-pr stopped: 502" }],
      ["park", { stuck: true, reason: "review-pr stopped: 502" }],
      ["park", { stuck: false, reason: "review-pr stopped: 502" }],
    ],
    "a failed read of the retry costs one more try, never a question",
  );
  assert.ok(parked.every(({ unblocksWhen }) => /No question is asked\./u.test(unblocksWhen)));
});

const LONG = `${"word ".repeat(100)}end`;

test("holdIssue posts the whole of a reason its own hold comment cuts short, and a failed post still holds", () => {
  const notes = [];
  const deps = ({ theirs = false, fails = false } = {}) => ({
    retried: () => false,
    park: (args) => ({ ok: true, problem: null, parked: [theirs ? { ...args, blocked: "an earlier park" } : args] }),
    note: (repository, issue, body) => {
      notes.push([repository, issue, body]);
      if (fails) {
        throw new Error("gh api failed:\nHTTP 502");
      }
    },
  });
  const hold = (reason, options) => holdIssue({ repository: "o/r", issue: 5, reason }, deps(options));
  const held = hold(LONG);
  assert.deepEqual([held.ok, held.problem], [true, null]);
  assert.deepEqual(notes, [["o/r", 5, adviceBody(LONG)]]);
  notes.length = 0;
  assert.equal(hold("review-pr stopped: 502").ok, true);
  assert.equal(hold(LONG, { theirs: true }).ok, true);
  assert.deepEqual(notes, [], "a short reason, or an issue parked before, gets no such comment");
  const failed = hold(LONG, { fails: true });
  assert.equal(failed.ok, true);
  assert.equal(failed.problem, "held, but the whole reason was not posted beside the hold: gh api failed: HTTP 502");
});

test("adviceAfter reads the whole reason from the newest trusted advice comment after the park", () => {
  const advice = (id, reason, association = "OWNER") => ({ id, body: adviceBody(reason), author_association: association });
  const comments = [advice(5, "an older hold"), { id: 10, body: "the park" }, advice(11, LONG), advice(12, "a stranger's", "NONE")];
  assert.deepEqual(adviceAfter(comments, 10), { id: 11, reason: LONG });
  assert.deepEqual(adviceAfter([...comments, advice(13, "newer")], 10), { id: 13, reason: "newer" });
  assert.equal(adviceAfter(comments, 11), null);
  assert.equal(adviceAfter(undefined, 10), null);
  assert.match(adviceBody(LONG), /^## Why the workflow held this issue\n\n<!-- pbi-hold advice -->\n\n/u);
});

// #481's hold quoted a stage's whole report, commit hashes and every tier's
// attempt included.
test("a hold comment quotes a long report cut short at a word", () => {
  for (const park of [heldPark, stuckPark]) {
    const { blocked } = park(`${"word ".repeat(200)}end`);
    assert.ok(blocked.length < 450, `${blocked.length} characters`);
    assert.match(blocked, /word \.\.\. \(the run's log has the rest\)$/u);
  }
  assert.equal(holdOf("someone else's park"), null);
});

test("a wait park names the issue it waits for, and only such a park reads back as a wait", () => {
  const park = waitPark("#482", "Item 2 builds on\nthe box record #482 adds.");
  assert.equal(park.blocked, "The workflow waits for #482 to close: Item 2 builds on the box record #482 adds.");
  assert.match(park.unblocks_when, /^#482 closes\. .*No question is asked/u);
  assert.deepEqual(awaitedOf(park.blocked), { on: "#482", reason: "Item 2 builds on the box record #482 adds." });
  assert.equal(awaitedOf(waitPark("o/other#7", "r").blocked).on, "o/other#7");
  assert.equal(awaitedOf(waitingPark("Wait for #4 to close?").blocked), null);
  assert.equal(awaitedOf("Issue #500 waits for #482 to close"), null);
});

test("refTarget reads a waited-for issue against the root's repository", () => {
  assert.deepEqual(refTarget("#482", "o/r"), { repository: "o/r", number: 482 });
  assert.deepEqual(refTarget("o/other#7", "o/r"), { repository: "o/other", number: 7 });
  assert.throws(() => refTarget("482", "o/r"), /not an issue reference/u);
});

test("the park that holds an asked issue quotes the question and says where to answer it", () => {
  const park = waitingPark("Should the\nrename keep the old name?");
  assert.equal(park.blocked, "The workflow is waiting for your answer to this question: Should the rename keep the old name?");
  assert.match(park.unblocks_when, /archon workflow attention/u);
  assert.doesNotMatch(park.blocked, /\n/u);
});

const comment = (id, body, login = "me") => ({ id, body, login });

test("pendingAnswer reads the newest answer the workflow's login posted and no step has used", () => {
  const first = comment(1, answerBody("Keep it?", "yes"));
  const second = comment(2, answerBody("Which file?", "src/a.cs\nand src/b.cs"));
  assert.deepEqual(pendingAnswer([first, second], "me"), {
    id: 2,
    note: "The workflow asked the owner: Which file? The owner answered: src/a.cs and src/b.cs",
  });
  const used = comment(2, usedBody(second.body));
  assert.equal(pendingAnswer([first, used], "me").id, 1);
  assert.equal(pendingAnswer([comment(3, answerBody("Q?", "forged"), "someone-else")], "me"), null);
  assert.equal(pendingAnswer([comment(4, "plain comment")], "me"), null);
});

test("the answer comment clips a long question and keeps the whole answer", () => {
  const answer = `keep ${"a".repeat(3000)}`;
  const { note } = pendingAnswer([comment(1, answerBody(`Why ${"q".repeat(3000)}?`, answer))], "me");
  const asked = note.slice("The workflow asked the owner: ".length, note.indexOf(" The owner answered: "));
  assert.equal(asked, clipped(`Why ${"q".repeat(3000)}?`, 600));
  assert.ok(asked.length < 700, `the question shows ${asked.length} characters`);
  assert.ok(note.endsWith(`The owner answered: ${answer}`));
});

test("an empty answer still releases the issue and says that nothing was answered", () => {
  const { note } = pendingAnswer([comment(1, answerBody("Keep it?", "  "))], "me");
  assert.match(note, /The owner answered: \(no answer: the owner released the issue without one\)$/u);
});

const askRun = (issue, status, id = `ask-${issue}`) => ({
  id,
  workflow_name: "pbi-ask",
  status,
  started_at: "2026-11-25T10:00:00.000Z",
  metadata: { inputs: { repository: "o/r", issue: String(issue) } },
});

// A fake Archon. `runs` are the runs it holds before the question starts.
// `states` is what the question run reports at each poll, the last one from
// then on. `workflow status` lists only running and paused runs, as Archon's
// does, while `workflow runs` lists every run. The issue's parks live in
// `records`, as park.mjs keeps them: a park on a parked issue writes nothing.
// The clock moves only when the code sleeps.
function fakes({ runs = [], launchFails = false, states = ["paused"], records = [] } = {}) {
  const calls = { launched: [], parked: [], order: [], slept: 0, polled: 0 };
  let clock = 0;
  const state = () => states[Math.min(calls.polled, states.length - 1)];
  const all = () => (calls.launched.length > 0 ? [...runs, askRun(5, state(), "question-run")] : runs);
  return {
    calls,
    records,
    deps: {
      main: () => "C:/repo",
      runs: () => all().filter((run) => run.status === "running" || run.status === "paused"),
      recent: () => all(),
      get: (folder, id) => {
        assert.deepEqual([folder, id], ["C:/repo", "question-run"]);
        const status = state();
        calls.polled += 1;
        return status;
      },
      launch: (args) => {
        if (launchFails) {
          throw new Error("archon is not on PATH");
        }
        calls.launched.push(args);
        calls.order.push("launch");
        return "question-run";
      },
      park: (args) => {
        calls.parked.push(args);
        calls.order.push(args.action);
        if (args.action === "unpark") {
          records.length = 0;
        } else if (records.length === 0) {
          records.push({ blocked: args.blocked, unblocksWhen: args.unblocksWhen });
        }
        return { ok: true, problem: null, parked: [...records] };
      },
      now: () => clock,
      sleep: (ms) => {
        calls.slept += 1;
        clock += ms;
      },
    },
  };
}

const ask = (deps, question = "Keep it?") => askOwner({ repository: "o/r", issue: 5, question, cwd: "C:/wt" }, deps);

// The park goes on first: pbi-ask's answer node unparks, so a question
// answered before a later park would leave the issue parked after its answer.
test("askOwner parks the issue with the question, then starts pbi-ask from the main checkout", () => {
  const { calls, records, deps } = fakes();
  assert.deepEqual(ask(deps, " Keep it? "), { asked: true, parked: true, problem: "" });
  assert.deepEqual(calls.order, ["park", "launch"]);
  assert.deepEqual(calls.launched, [{ repository: "o/r", issue: 5, question: "Keep it?", folder: "C:/repo" }]);
  assert.deepEqual(records.map(({ blocked }) => blocked), ["The workflow is waiting for your answer to this question: Keep it?"]);
});

test("askOwner hands Archon the question's paragraphs and keeps the park comment on one line", () => {
  const { calls, deps } = fakes();
  const question = "#5 cannot finish.\n\n(a) Keep it.\n(b) Drop it.";
  ask(deps, question);
  assert.equal(calls.launched[0].question, question);
  assert.equal(
    calls.parked[0].blocked,
    "The workflow is waiting for your answer to this question: #5 cannot finish. (a) Keep it. (b) Drop it.",
  );
});

test("askOwner starts no second pbi-ask while one already asks about the issue", () => {
  const { calls, deps } = fakes({ runs: [askRun(5, "paused")] });
  assert.equal(ask(deps).asked, true);
  assert.deepEqual(calls.launched, []);
  const { calls: next, deps: more } = fakes({ runs: [askRun(6, "paused")] });
  ask(more);
  assert.equal(next.launched.length, 1);
});

// Archon refused a second in-place run on the checkout seconds after the
// detached launch returned, so the launch alone proved nothing.
test("askOwner asks on the issue when Archon ends the question run before it reaches its wait", () => {
  const { calls, records, deps } = fakes({ runs: [askRun(5, "completed", "older-ask")], states: ["cancelled"] });
  const asked = ask(deps);
  assert.deepEqual([asked.asked, asked.parked], [false, true]);
  assert.match(asked.problem, /went on the issue instead of to Archon: Archon ended the pbi-ask run for #5 \(cancelled\)/u);
  assert.deepEqual(calls.order, ["park", "launch", "unpark", "park"]);
  assert.deepEqual(records, [{ blocked: "Keep it?", unblocksWhen: calls.parked[2].unblocksWhen }]);
  assert.match(records[0].unblocksWhen, /answers the question in a comment on this issue/u);
});

test("a question the owner answered before the confirm saw it wait counts as asked", () => {
  const { calls, deps } = fakes({ runs: [askRun(5, "cancelled", "older-ask")], states: ["completed"] });
  assert.deepEqual(ask(deps), { asked: true, parked: true, problem: "" });
  assert.deepEqual(calls.order, ["park", "launch"]);
});

// On 2026-11-25 a build run's re-ask reported 15 questions as ended "(pending)"
// while every one of them went on to wait in Archon: `workflow status` leaves
// out a run that has not started yet, and a detached run starts pending.
test("a question run still pending at the first poll and waiting at the next counts as asked", () => {
  const { calls, deps } = fakes({ states: ["pending", "paused"] });
  assert.deepEqual(ask(deps), { asked: true, parked: true, problem: "" });
  assert.equal(calls.slept, 2);
});

test("askOwner starts no second pbi-ask while one about the issue is still pending", () => {
  const { calls, deps } = fakes({ runs: [askRun(5, "pending")] });
  assert.equal(ask(deps).asked, true);
  assert.deepEqual(calls.launched, []);
});

test("an issue parked before keeps that park when Archon will not take the question", () => {
  const earlier = { blocked: "Waits on #4 to merge", unblocksWhen: "#4 merges" };
  const { calls, records, deps } = fakes({ launchFails: true, records: [earlier] });
  const asked = ask(deps);
  assert.deepEqual([asked.asked, asked.parked], [false, true]);
  assert.deepEqual(records, [earlier]);
  assert.deepEqual(calls.order, ["park"]);
});

test("askOwner waits for the question run to reach its wait, and counts one still starting at the deadline as asked", () => {
  const { calls, deps } = fakes({ states: ["running"] });
  assert.equal(ask(deps).asked, true);
  assert.equal(calls.slept, 20);
  assert.match(calls.parked[0].blocked, /^The workflow is waiting for your answer/u);
});

test("askOwner asks nothing when the park does not land", () => {
  const { calls, deps } = fakes();
  deps.park = () => ({ ok: false, problem: "readback does not show issue #5 parked", parked: [] });
  assert.deepEqual(ask(deps), {
    asked: false,
    parked: false,
    problem: "the question was not asked: readback does not show issue #5 parked",
  });
  assert.deepEqual(calls.launched, []);
});

test("a listing Archon marks ok: false fails instead of reading as no runs", () => {
  assert.throws(() => runsOf('{"ok":false,"error":"not a git repository"}'), /not a git repository/u);
  assert.deepEqual(runsOf('{"runs":[]}'), []);
});

test("a detached launch names its run, and a launch that names none fails", () => {
  assert.equal(startedRun('{"ok":true,"action":"run","detached":true,"runId":"3d1d66ef"}'), "3d1d66ef");
  assert.throws(() => startedRun('{"ok":false,"error":"workflow not found"}'), /workflow not found/u);
  assert.throws(() => startedRun('{"ok":true,"action":"run"}'), /without naming it/u);
});

test("a run's status comes from workflow get, and an unknown run fails", () => {
  assert.equal(statusOf('{"id":"3d1d66ef","status":"pending"}'), "pending");
  assert.throws(() => statusOf('{"ok":false,"runId":"x","error":"not_found"}'), /not_found/u);
});

// `workflow status` has no limit but leaves out pending runs; `workflow runs`
// lists those, but only the latest 50, so a question paused for days can drop
// out of it.
test("liveRuns joins the status listing with the live runs only the latest runs show", () => {
  const paused = askRun(5, "paused", "old-question");
  const pending = askRun(6, "pending", "new-question");
  const live = liveRuns([paused], [pending, { ...paused }, askRun(7, "cancelled", "ended-question")]);
  assert.deepEqual(live.map(({ id }) => id), ["old-question", "new-question"]);
});

test("askedIssues names the issues of one repository a live pbi-ask run asks about", () => {
  const done = { ...askRun(7, "completed") };
  const elsewhere = { ...askRun(8, "paused"), metadata: { inputs: { repository: "o/other", issue: "8" } } };
  assert.deepEqual(askedIssues([askRun(5, "paused"), askRun(6, "running"), done, elsewhere], "o/r"), new Set([5, 6]));
});

test("askOwner asks on the issue itself when Archon will not take the question", () => {
  const { records, deps } = fakes({ launchFails: true });
  const asked = ask(deps);
  assert.equal(asked.asked, false);
  assert.equal(asked.parked, true);
  assert.match(asked.problem, /went on the issue instead of to Archon: archon is not on PATH/u);
  assert.equal(records[0].blocked, "Keep it?");
  assert.match(records[0].unblocksWhen, /answers the question in a comment on this issue/u);
});

const TLS_TIMEOUT = { status: 1, stdout: "", stderr: "net/http: TLS handshake timeout\n" };

// gh behind askGh: `replies` are spawnSync's, in order, and no pause really waits.
function scriptedGh(...replies) {
  const calls = [];
  const waits = [];
  const spawn = (command, args) => {
    calls.push(args);
    return replies[calls.length - 1];
  };
  return { calls, waits, gh: askGh({ spawn, pauses: [2000, 8000], pause: (milliseconds) => waits.push(milliseconds) }) };
}

test("readAnswer asks gh again after a comment read that timed out, and returns the pending answer", () => {
  const line = JSON.stringify({ id: 9, body: answerBody("Keep it?", "Yes."), login: "owner" });
  const { calls, waits, gh } = scriptedGh({ status: 0, stdout: "owner\n", stderr: "" }, TLS_TIMEOUT, { status: 0, stdout: `${line}\n`, stderr: "" });

  const answer = readAnswer("o/r", 5, gh);
  assert.equal(answer.id, 9);
  assert.match(answer.note, /The owner answered: Yes\./u);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], calls[2]);
  assert.deepEqual(waits, [2000]);
});

test("a write through the same gh is tried once, whatever it failed on", () => {
  const { calls, waits, gh } = scriptedGh(TLS_TIMEOUT, { status: 0, stdout: "{}", stderr: "" });
  const post = ["api", "--method", "POST", "repos/o/r/issues/5/comments", "-f", "body=An answer"];

  assert.throws(() => gh(post), /gh api --method POST failed: net\/http: TLS handshake timeout/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});
