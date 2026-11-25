import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBody, askOwner, ownerQuestion, pendingAnswer, usedBody, waitingPark } from "./ask.mjs";

test("ownerQuestion puts what stopped, what would let it go on, and the reply in their own paragraphs", () => {
  const question = ownerQuestion({
    blocked: "The merge stage stopped on #5:\nthe build check failed.",
    unblocks_when: "Someone fixes the build.",
  });
  assert.equal(
    question,
    "The merge stage stopped on #5: the build check failed.\n\n" +
      "What would let it go on: Someone fixes the build.\n\n" +
      "Reply once that is done, or say how the workflow should go on instead.",
  );
  assert.equal(
    ownerQuestion({ blocked: "", unblocks_when: "" }),
    "The workflow stopped on this issue without saying why.\n\n" +
      "Reply once that is done, or say how the workflow should go on instead.",
  );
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

test("an empty answer still releases the issue and says that nothing was answered", () => {
  const { note } = pendingAnswer([comment(1, answerBody("Keep it?", "  "))], "me");
  assert.match(note, /The owner answered: \(no answer: the owner released the issue without one\)$/u);
});

function fakes({ runs = [], launchFails = false } = {}) {
  const calls = { launched: [], parked: [] };
  return {
    calls,
    deps: {
      main: () => "C:/repo",
      runs: () => runs,
      launch: (args) => {
        if (launchFails) {
          throw new Error("archon is not on PATH");
        }
        calls.launched.push(args);
      },
      park: (args) => {
        calls.parked.push(args);
        return { ok: true, problem: null };
      },
    },
  };
}

test("askOwner starts pbi-ask from the main checkout, then parks the issue with the question", () => {
  const { calls, deps } = fakes();
  const asked = askOwner({ repository: "o/r", issue: 5, question: " Keep it? ", cwd: "C:/wt" }, deps);
  assert.deepEqual(asked, { asked: true, parked: true, problem: "" });
  assert.deepEqual(calls.launched, [{ repository: "o/r", issue: 5, question: "Keep it?", folder: "C:/repo" }]);
  assert.match(calls.parked[0].blocked, /^The workflow is waiting for your answer to this question: Keep it\?$/u);
});

test("askOwner hands Archon the question's paragraphs and keeps the park comment on one line", () => {
  const { calls, deps } = fakes();
  const question = "#5 cannot finish.\n\n(a) Keep it.\n(b) Drop it.";
  askOwner({ repository: "o/r", issue: 5, question, cwd: "C:/wt" }, deps);
  assert.equal(calls.launched[0].question, question);
  assert.equal(
    calls.parked[0].blocked,
    "The workflow is waiting for your answer to this question: #5 cannot finish. (a) Keep it. (b) Drop it.",
  );
});

test("askOwner starts no second pbi-ask while one already asks about the issue", () => {
  const open = { workflow_name: "pbi-ask", status: "paused", metadata: { inputs: { repository: "o/r", issue: "5" } } };
  const { calls, deps } = fakes({ runs: [open] });
  assert.equal(askOwner({ repository: "o/r", issue: 5, question: "Keep it?", cwd: "C:/wt" }, deps).asked, true);
  assert.deepEqual(calls.launched, []);
  const other = { ...open, metadata: { inputs: { repository: "o/r", issue: "6" } } };
  const { calls: next, deps: more } = fakes({ runs: [other] });
  askOwner({ repository: "o/r", issue: 5, question: "Keep it?", cwd: "C:/wt" }, more);
  assert.equal(next.launched.length, 1);
});

test("askOwner asks on the issue itself when Archon will not take the question", () => {
  const { calls, deps } = fakes({ launchFails: true });
  const asked = askOwner({ repository: "o/r", issue: 5, question: "Keep it?", cwd: "C:/wt" }, deps);
  assert.equal(asked.asked, false);
  assert.equal(asked.parked, true);
  assert.match(asked.problem, /went on the issue instead of to Archon: archon is not on PATH/u);
  assert.equal(calls.parked[0].blocked, "Keep it?");
  assert.match(calls.parked[0].unblocksWhen, /answers the question in a comment on this issue/u);
});
