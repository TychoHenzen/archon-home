import assert from "node:assert/strict";
import { test } from "node:test";
import { askedIssues, askOwner, liveRuns, runsOf, startRun, startedRun, statusOf } from "./ask.mjs";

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

test("worker launches keep their inputs and branch on Archon 0.19 and 0.20", () => {
  const folder = process.cwd();
  const runOn = (version, steps) => {
    const calls = [];
    const invoke = (command, args, options) => {
      assert.equal(command, "archon");
      assert.equal(options.cwd, folder);
      calls.push(args);
      if (args[0] === "version") return { status: 0, stdout: `Archon CLI v${version}\n` };
      return { status: 0, stdout: JSON.stringify(steps.shift()) };
    };
    const id = startRun("pbi-build-work", ["issue=5"], folder, ["--branch", "codex/5-x"], invoke);
    return { id, calls };
  };
  const tail = ["--json", "--branch", "codex/5-x", "--input", "issue=5"];
  assert.deepEqual(runOn("0.19.0", [{ runId: "old-run" }]), {
    id: "old-run",
    calls: [["version"], ["workflow", "run", "pbi-build-work", "--detach", ...tail]],
  });
  assert.deepEqual(runOn("0.20.2", [
    { projects: [{ id: "another-project", path: `${folder}/another` }, { id: "project-id", path: folder }] },
    { status: "pending", receiptId: "receipt-id" },
    { bindings: [{ disposition: { status: "admitted", runId: "new-run" } }] },
  ]), {
    id: "new-run",
    calls: [
      ["version"], ["project", "list", "--json"],
      ["workflow", "run", "--workflow", "pbi-build-work", "--project", "project-id", "--no-follow", ...tail],
      ["trigger", "inspect", "receipt-id"],
    ],
  });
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
