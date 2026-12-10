import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { adviceBody, heldPark, retryNote, stuckPark, unaskedPark, waitingPark, waitPark } from "./ask.mjs";
import { BUDGET_MS, planOfPark, reaskPlan, releaseNote, sweep } from "./reask.mjs";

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

// A hold written before the resolver existed, as #481's was on 2026-11-24.
const session = { blocked: "next-ticket left uncommitted paths", unblocks_when: "keep or revert it" };
const held = { blocked: session.blocked, unblocksWhen: session.unblocks_when };

test("planOfPark re-asks only a question the workflow asked, waits on a wait park, and releases any other", () => {
  const read = ({ blocked, unblocks_when: unblocksWhen }) => planOfPark({ blocked, unblocksWhen });
  assert.deepEqual(read(waitingPark("Should the rename keep the old name?")), {
    act: "ask",
    question: "Should the rename keep the old name?",
  });
  assert.deepEqual(read(unaskedPark("May the full run go ahead?")), { act: "ask", question: "May the full run go ahead?" });
  assert.deepEqual(read(waitPark("#482", "Item 2 builds on #482.")), { act: "wait", on: "#482" });
  assert.deepEqual(read(session), { act: "release", held });
  assert.deepEqual(read(heldPark("review-pr stopped: GitHub returned 502")), {
    act: "retry",
    reason: "review-pr stopped: GitHub returned 502",
  });
  assert.deepEqual(read(stuckPark("review-pr stopped again")), { act: "keep" });
});

// On 2026-11-25 the re-ask put ten such holds on the owner's attention page
// as questions: refinement notes, a run that ended after no steps, and a
// wait for another issue to merge.
test("every open parked root with no live question is planned by who wrote its park", () => {
  const issues = [
    issue(477, [parkComment(10, waitingPark("Which limit applies?"))]),
    issue(481, [parkComment(11, session)]),
    issue(482, [parkComment(12, unaskedPark("May the full run go ahead?"))]),
    issue(500, [parkComment(13, waitPark("#482", "Item 2 builds on #482."))]),
  ];
  assert.deepEqual(plan(issues), [
    { number: 477, parkId: 10, act: "ask", question: "Which limit applies?" },
    { number: 481, parkId: 11, act: "release", held },
    { number: 482, parkId: 12, act: "ask", question: "May the full run go ahead?" },
    { number: 500, parkId: 13, act: "wait", on: "#482" },
  ]);
});

test("a quiet hold's retry takes the whole reason from the comment posted beside its park", () => {
  const whole = `review-pr stopped: ${"the check timed out ".repeat(30)}`.trim();
  const advice = (id, reason) => ({ id, body: adviceBody(reason), author_association: "OWNER" });
  const comments = [advice(9, "an earlier hold's"), parkComment(10, heldPark(whole)), advice(11, whole)];
  assert.deepEqual(plan([issue(7, comments)]), [{ number: 7, parkId: 10, act: "retry", reason: whole, adviceId: 11 }]);
  assert.equal(plan([issue(7, comments.slice(0, 2))])[0].adviceId, undefined, "an older comment is another hold's");
  const waiting = [parkComment(10, waitingPark("Which limit applies?")), advice(11, whole)];
  assert.deepEqual(plan([issue(8, waiting)]), [{ number: 8, parkId: 10, act: "ask", question: "Which limit applies?" }]);
});

test("a root whose question waits in Archon, that is not parked, or that is closed is left alone", () => {
  const parked = [parkComment(10, waitingPark("Which limit applies?"))];
  assert.deepEqual(plan([issue(1, parked)], [1]), []);
  assert.deepEqual(plan([issue(1, [parkComment(10, session)])], [1]), [], "an old hold still asked in Archon stays");
  assert.deepEqual(plan([issue(2, [])]), []);
  assert.deepEqual(plan([issue(3, parked, "closed")]), []);
  assert.deepEqual(plan([issue(4, [parkComment(10, waitingPark("q"), "NONE")])]), [], "a stranger's park holds nothing");
  assert.deepEqual(reaskPlan({ groups: [{ rootIssueNumber: 5 }], issues: [], asking: new Set() }), []);
});

test("the note on a released issue says why it came off hold and keeps what the hold said", () => {
  const body = releaseNote(held);
  assert.match(body, /^## Released from hold\n\n/u);
  assert.match(body, /asked no question/u);
  assert.match(body, /The hold said: next-ticket left uncommitted paths\n\nIt was to come off when: keep or revert it\n$/u);
});

const fakes = (answers, { unparkFails = [], noteFails = [], dropFails = [], open = [], clock = { at: 0 } } = {}) => {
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
      isOpen: (repository, ref) => {
        assert.equal(repository, "o/r");
        calls.push(["open", ref]);
        return open.includes(ref);
      },
      note: (repository, number, body) => {
        assert.ok(body === releaseNote(held) || body === retryNote("it stopped"), body);
        calls.push(["note", number]);
        if (noteFails.includes(number)) {
          throw new Error("gh api failed:\nHTTP 502");
        }
      },
      drop: (repository, id) => {
        assert.equal(repository, "o/r");
        calls.push(["drop", id]);
        if (dropFails.includes(id)) {
          throw new Error("gh api failed:\nHTTP 502");
        }
      },
    },
  };
};

const swept = (steps, deps) => sweep({ plan: steps, repository: "o/r", cwd: ".", deadline: BUDGET_MS }, deps);
const report = (fields) => ({
  asked: [],
  unparked: [],
  released: [],
  retried: [],
  stuck: [],
  waiting: [],
  problems: [],
  later: [],
  ...fields,
});
const asking = (number) => ({ number, parkId: 10, act: "ask", question: `q${number}` });

test("an answer posted after the park releases the issue instead of asking twice", () => {
  const { calls, deps } = fakes({ 1: { id: 11, note: "" }, 3: { id: 9, note: "" } });
  assert.deepEqual(swept([asking(1), asking(3)], deps), report({ asked: [3], unparked: [1] }));
  assert.deepEqual(calls, [
    ["unpark", 1],
    ["put", 3, "q3"],
  ]);
});

test("sweep reports an issue that fails and goes on with the rest", () => {
  const { calls, deps } = fakes({ 4: { id: 12, note: "" }, 5: new Error("gh api failed: HTTP 502") }, { unparkFails: [4] });
  assert.deepEqual(
    swept([1, 2, 4, 5].map(asking), deps),
    report({
      asked: [1],
      problems: [
        "#2: Archon ended the pbi-ask run for #2 before it reached its question",
        "#4: readback does not show issue #4 unparked",
        "#5: gh api failed: HTTP 502",
      ],
    }),
  );
  assert.deepEqual(calls, [
    ["put", 1, "q1"],
    ["put", 2, "q2"],
    ["unpark", 4],
  ]);
});

test("a hold that asked no question goes back to its queue with a note, and is never put to the owner", () => {
  const steps = [6, 7, 8].map((number) => ({ number, parkId: 10, act: "release", held }));
  const { calls, deps } = fakes({}, { unparkFails: [8], noteFails: [7] });
  assert.deepEqual(
    swept(steps, deps),
    report({
      released: [6, 7],
      problems: [
        "#7: released, but the note saying why was not posted: gh api failed: HTTP 502",
        "#8: readback does not show issue #8 unparked",
      ],
    }),
  );
  assert.deepEqual(calls, [
    ["unpark", 6],
    ["note", 6],
    ["unpark", 7],
    ["note", 7],
    ["unpark", 8],
  ]);
});

test("a wait hold stays while its issue is open, and comes off once that issue closes", () => {
  const steps = [
    { number: 500, parkId: 10, act: "wait", on: "#482" },
    { number: 496, parkId: 10, act: "wait", on: "o/r#490" },
  ];
  const { calls, deps } = fakes({}, { open: ["#482"] });
  assert.deepEqual(swept(steps, deps), report({ unparked: [496], waiting: [500] }));
  assert.deepEqual(calls, [
    ["open", "#482"],
    ["open", "o/r#490"],
    ["unpark", 496],
  ]);
});

test("sweep starts no ask once the deadline has passed, and leaves the rest for the next run", () => {
  const clock = { at: 0 };
  const { calls, deps } = fakes({}, { clock });
  const put = deps.put;
  deps.put = (args) => {
    put(args);
    clock.at += BUDGET_MS / 2;
  };
  assert.deepEqual(swept([1, 3, 4, 5].map(asking), deps), report({ asked: [1, 3], later: [4, 5] }));
  assert.deepEqual(calls.map(([, number]) => number), [1, 3]);
});

// The owner asked on 2026-11-27 that a stop the workflow cannot remove never
// becomes a question: it is tried once more, then left held.
test("a quiet hold comes off once with a note, and a stuck one stays, with nothing asked", () => {
  const steps = [
    { number: 7, parkId: 10, act: "retry", reason: "it stopped" },
    { number: 8, parkId: 10, act: "keep" },
    { number: 9, parkId: 10, act: "retry", reason: "it stopped" },
  ];
  const { calls, deps } = fakes({}, { noteFails: [9] });
  assert.deepEqual(
    swept(steps, deps),
    report({
      retried: [7, 9],
      stuck: [8],
      problems: ["#9: released, but the note saying so was not posted: gh api failed: HTTP 502"],
    }),
  );
  assert.deepEqual(calls, [
    ["unpark", 7],
    ["note", 7],
    ["unpark", 9],
    ["note", 9],
  ]);
});

test("a retry note that carries the whole reason removes the comment that kept it, and keeps it when the note fails", () => {
  const steps = [7, 8, 9].map((number) => ({ number, parkId: 10, act: "retry", reason: "it stopped", adviceId: number * 10 }));
  const { calls, deps } = fakes({}, { noteFails: [8], dropFails: [90] });
  assert.deepEqual(
    swept(steps, deps),
    report({
      retried: [7, 8, 9],
      problems: [
        "#8: released, but the note saying so was not posted: gh api failed: HTTP 502",
        "#9: released, but the comment with the hold's whole reason stayed: gh api failed: HTTP 502",
      ],
    }),
  );
  assert.deepEqual(calls, [
    ["unpark", 7],
    ["note", 7],
    ["drop", 70],
    ["unpark", 8],
    ["note", 8],
    ["unpark", 9],
    ["note", 9],
    ["drop", 90],
  ]);
});

test("the retry note keeps why the issue was held and marks the retry spent", () => {
  const body = retryNote("review-pr stopped: GitHub returned 502");
  assert.match(body, /^## Trying again\n\n/u);
  assert.match(body, /It was held because: review-pr stopped: GitHub returned 502\n\n<!-- pbi-hold retried -->\n$/u);
});
