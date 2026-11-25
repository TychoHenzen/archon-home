import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ownerQuestion, unaskedPark, waitingPark } from "./ask.mjs";
import { BUDGET_MS, questionOfPark, reaskPlan, sweep } from "./reask.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

// The snapshot keeps a comment's id, body and author association, no author.
const parkComment = (id, { blocked, unblocks_when: unblocksWhen }, association = "OWNER") => ({
  id,
  body: renderParkedRecord({ blocked, unblocksWhen }),
  author_association: association,
});
const issue = (number, comments, state = "open") => ({ number, state, comments });
const plan = (issues, asking = []) =>
  reaskPlan({ groups: issues.map(({ number }) => ({ rootIssueNumber: number })), issues, asking: new Set(asking) });

test("questionOfPark reads the question back from a waiting park, and asks what stopped for any other", () => {
  const waiting = waitingPark("Should the rename keep the old name?");
  assert.equal(questionOfPark({ blocked: waiting.blocked, unblocksWhen: waiting.unblocks_when }), "Should the rename keep the old name?");
  const session = { blocked: "next-ticket left uncommitted paths", unblocksWhen: "the owner keeps or reverts that commit" };
  assert.equal(questionOfPark(session), ownerQuestion({ blocked: session.blocked, unblocks_when: session.unblocksWhen }));
});

// #477 and #489 kept a park saying the workflow waited for an answer after
// Archon cancelled their questions; #481 and #482 were parked by a session
// with no question asked at all.
test("every open parked root with no live question is planned, whoever wrote its park", () => {
  const session = { blocked: "next-ticket left uncommitted paths", unblocks_when: "keep or revert it" };
  const issues = [
    issue(477, [parkComment(10, waitingPark("Which limit applies?"))]),
    issue(481, [parkComment(11, session)]),
    issue(482, [parkComment(12, unaskedPark("May the full run go ahead?"))]),
  ];
  assert.deepEqual(plan(issues), [
    { number: 477, parkId: 10, question: "Which limit applies?" },
    { number: 481, parkId: 11, question: ownerQuestion(session) },
    { number: 482, parkId: 12, question: ownerQuestion({ blocked: "May the full run go ahead?", unblocks_when: unaskedPark("").unblocks_when }) },
  ]);
});

test("a root whose question waits in Archon, that is not parked, or that is closed is left alone", () => {
  const parked = [parkComment(10, waitingPark("Which limit applies?"))];
  assert.deepEqual(plan([issue(1, parked)], [1]), []);
  assert.deepEqual(plan([issue(2, [])]), []);
  assert.deepEqual(plan([issue(3, parked, "closed")]), []);
  assert.deepEqual(plan([issue(4, [parkComment(10, waitingPark("q"), "NONE")])]), [], "a stranger's park holds nothing");
  assert.deepEqual(reaskPlan({ groups: [{ rootIssueNumber: 5 }], issues: [], asking: new Set() }), []);
});

const fakes = (answers, unparkFails = [], clock = { at: 0 }) => {
  const calls = [];
  return {
    calls,
    deps: {
      now: () => clock.at,
      answer: (repository, number) => {
        if (answers[number] instanceof Error) {
          throw answers[number];
        }
        return answers[number] ?? null;
      },
      put: ({ issue: number, question }) => {
        calls.push(["put", number, question]);
        if (number === 2) {
          throw new Error("Archon ended the pbi-ask run for #2\nbefore it reached its question");
        }
      },
      park: ({ action, issue: number }) => {
        calls.push([action, number]);
        return unparkFails.includes(number) ? { ok: false, problem: `readback does not show issue #${number} unparked` } : { ok: true, problem: null };
      },
    },
  };
};

test("an answer posted after the park releases the issue instead of asking twice", () => {
  const steps = [
    { number: 1, parkId: 10, question: "q1" },
    { number: 3, parkId: 10, question: "q3" },
  ];
  const { calls, deps } = fakes({ 1: { id: 11, note: "" }, 3: { id: 9, note: "" } });
  assert.deepEqual(sweep({ plan: steps, repository: "o/r", cwd: "." }, deps), { asked: [3], unparked: [1], problems: [], later: [] });
  assert.deepEqual(calls, [
    ["unpark", 1],
    ["put", 3, "q3"],
  ]);
});

test("sweep reports an issue that fails and goes on with the rest", () => {
  const steps = [
    { number: 1, parkId: 10, question: "q1" },
    { number: 2, parkId: 10, question: "q2" },
    { number: 4, parkId: 10, question: "q4" },
    { number: 5, parkId: 10, question: "q5" },
  ];
  const { calls, deps } = fakes({ 4: { id: 12, note: "" }, 5: new Error("gh api failed: HTTP 502") }, [4]);
  assert.deepEqual(sweep({ plan: steps, repository: "o/r", cwd: "." }, deps), {
    asked: [1],
    unparked: [],
    problems: [
      "#2: Archon ended the pbi-ask run for #2 before it reached its question",
      "#4: readback does not show issue #4 unparked",
      "#5: gh api failed: HTTP 502",
    ],
    later: [],
  });
  assert.deepEqual(calls, [
    ["put", 1, "q1"],
    ["put", 2, "q2"],
    ["unpark", 4],
  ]);
});

test("sweep starts no ask once its time budget is spent, and leaves the rest for the next run", () => {
  const clock = { at: 0 };
  const { calls, deps } = fakes({}, [], clock);
  const put = deps.put;
  deps.put = (args) => {
    put(args);
    clock.at += BUDGET_MS / 2;
  };
  const steps = [1, 3, 4, 5].map((number) => ({ number, parkId: 10, question: `q${number}` }));
  assert.deepEqual(sweep({ plan: steps, repository: "o/r", cwd: "." }, deps), {
    asked: [1, 3],
    unparked: [],
    problems: [],
    later: [4, 5],
  });
  assert.deepEqual(calls.map(([, number]) => number), [1, 3]);
});
