import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { approvalShown, choiceOf, decideApproval, specApproval } from "./approval.mjs";
import { waitingPark } from "./ask.mjs";
import { EPIC_LABEL, SPLIT } from "./epic.mjs";
import { planOfPark } from "./reask.mjs";
import { approvalQuestion, approvalRecord, examplesHash, isApprovalQuestion } from "./spec.mjs";

const EXAMPLES = "## Examples\n\n### E1: total\n\n- Observe: the box shows 12";
const CRITERIA = "## Acceptance criteria\n\n- [ ] E1: the box shows 12";
const spec = (kind) => `<!-- archon:spec kind=${kind} -->\n\n## Request\n\nx\n\n${EXAMPLES}\n\n${CRITERIA}\n\n## Out of scope\n\n- y\n`;
const chore = "<!-- archon:spec kind=chore -->\n\n## Goal\n\nx\n\n## Acceptance criteria\n\n- [ ] `npm run lint` exits 0\n";
const HASH = examplesHash(spec("feature"));
const { recordPrefix } = await importDodGuard("lib", "comment-record.mjs");

// Records every write, and reads back the issue it is given.
function fake({
  body = spec("feature"),
  comments = [],
  labels = [],
  todo = () => {},
  asked = { asked: true, parked: true, problem: "" },
} = {}) {
  const calls = [];
  const deps = {
    read: () => ({ body, comments, labels }),
    todo: (repository, issue) => {
      calls.push(["todo", issue]);
      todo();
    },
    ask: (args) => {
      calls.push(["ask", args.issue, args.question]);
      return asked;
    },
    comment: (repository, issue, text) => calls.push(["comment", issue, text]),
    answer: (repository, issue, question, text) => calls.push(["answer", issue, text]),
    park: ({ action, issue }) => {
      calls.push([action, issue]);
      return { ok: true };
    },
  };
  return { calls, deps };
}

const at = { repository: "o/r", issue: 5, cwd: "." };

// A chore has no examples for the owner to approve, so its acceptance
// criteria are all the plain build needs.
test("a chore with acceptance criteria goes straight to Todo, and the owner is never asked", () => {
  const { calls, deps } = fake({ body: chore });
  assert.deepEqual(specApproval(at, deps), { state: "ready", blocked: "", problem: "" });
  assert.deepEqual(calls, [["todo", 5]]);
});

test("a feature asks the owner once, and an approved one goes to Todo", () => {
  const asking = fake();
  assert.equal(specApproval(at, asking.deps).state, "asked");
  assert.deepEqual(asking.calls, [["ask", 5, approvalQuestion(5)]]);
  const record = { body: approvalRecord(HASH), author_association: "OWNER" };
  const ready = fake({ comments: [record] });
  assert.equal(specApproval(at, ready.deps).state, "ready");
  assert.deepEqual(ready.calls, [["todo", 5]]);
});

// Write-off #60 reached Todo on 2026-12-04 as one spec labelled Effort 13,
// because this step moved every approved spec, whatever its size.
test("an epic refine-spec split stays where it is, and the owner is not asked about it", () => {
  const split = { body: `${recordPrefix(SPLIT)}\n\n- o/r#7 slice`, author_association: "OWNER" };
  const approval = { body: approvalRecord(HASH), author_association: "OWNER" };
  const { calls, deps } = fake({ labels: [EPIC_LABEL], comments: [approval, split] });

  assert.deepEqual(specApproval(at, deps), { state: "split", blocked: "", problem: "" });
  assert.deepEqual(calls, []);
});

test("an approved epic that was not split is blocked, and neither goes to Todo nor to the owner", () => {
  const approval = { body: approvalRecord(HASH), author_association: "OWNER" };
  const { calls, deps } = fake({ labels: ["enhancement", EPIC_LABEL], comments: [approval] });

  assert.match(specApproval(at, deps).blocked, /#5 is labelled Effort 13 - Epic, but refine-spec did not split it/u);
  assert.deepEqual(calls, []);
});

test("a spec with no marker, no criteria, no examples, a failed Todo or a failed ask is blocked", () => {
  assert.match(specApproval(at, fake({ body: "## Outcome\n\nx" }).deps).blocked, /no archon:spec marker/u);
  const bare = fake({ body: "<!-- archon:spec kind=chore -->\n\n## Goal\n\nx\n" });
  assert.match(specApproval(at, bare.deps).blocked, /no checkbox under ## Acceptance criteria/u);
  assert.deepEqual(bare.calls, []);
  const unexampled = fake({ body: `<!-- archon:spec kind=bug -->\n\n${CRITERIA}\n` });
  assert.match(specApproval(at, unexampled.deps).blocked, /no ## Examples/u);
  const refused = () => {
    throw new Error("no Project");
  };
  const approvedRecord = { body: approvalRecord(HASH), author_association: "OWNER" };
  const failedTodo = fake({ comments: [approvedRecord], todo: refused });
  assert.match(specApproval(at, failedTodo.deps).blocked, /could not be set to Todo: no Project/u);
  const unasked = { asked: false, parked: false, problem: "park failed" };
  assert.match(specApproval(at, fake({ asked: unasked }).deps).blocked, /could not be asked: park failed/u);
});

test("an approval question reask asks again from the park is still an approval", () => {
  const plan = planOfPark({ ...waitingPark(approvalQuestion(5)), unblocksWhen: "" });
  assert.equal(plan.act, "ask");
  assert.equal(isApprovalQuestion(plan.question), true);
});

test("the question shows the examples as the issue holds them, with their hash", () => {
  const shown = approvalShown({ ...at, question: approvalQuestion(5) }, fake().deps);
  assert.equal(shown.text, `${approvalQuestion(5)}\n\n${EXAMPLES}`);
  assert.equal(shown.hash, HASH);
  assert.deepEqual(
    shown.options.map(({ id }) => id),
    ["approve", "revise"],
  );
});

test("only approve chosen alone approves", () => {
  const answer = (decisions, text = "") => JSON.stringify({ decisions, text });
  assert.deepEqual(choiceOf(answer(["approve"], " ok ")), { approve: true, text: "ok" });
  assert.equal(choiceOf(answer(["approve", "revise"])).approve, false);
  assert.equal(choiceOf(answer([], "looks fine")).approve, false);
  assert.equal(choiceOf("not json").approve, false);
});

test("an approval records the hash shown and each example's, moves to Todo, then unparks", () => {
  const { calls, deps } = fake();
  const answer = JSON.stringify({ decisions: ["approve"], text: "" });
  const out = decideApproval({ ...at, question: "q", hash: HASH, answer }, deps);
  assert.deepEqual(out, { approved: true, answered: true, unparked: true, problem: "" });
  assert.deepEqual(calls, [
    ["comment", 5, approvalRecord(HASH, spec("feature"))],
    ["todo", 5],
    ["unpark", 5],
  ]);
  assert.match(calls[0][2], /\nExamples: [0-9a-f]{64}\nExample intro: [0-9a-f]{64}\nExample E1: [0-9a-f]{64}$/u);
});

// The owner approved the examples shown. An edit while the question waited,
// or a body that cannot be read, leaves a record naming the section alone.
test("an approval of examples edited since they were shown, or of an unreadable issue, names the section alone", () => {
  const answer = JSON.stringify({ decisions: ["approve"], text: "" });
  const edited = fake({ body: spec("feature").replace("shows 12", "shows 13") });
  decideApproval({ ...at, question: "q", hash: HASH, answer }, edited.deps);
  assert.equal(edited.calls[0][2], approvalRecord(HASH));
  assert.doesNotMatch(edited.calls[0][2], /^Example E1:/mu);

  const unreadable = fake();
  unreadable.deps.read = () => {
    throw new Error("gh failed");
  };
  const out = decideApproval({ ...at, question: "q", hash: HASH, answer }, unreadable.deps);
  assert.equal(unreadable.calls[0][2], approvalRecord(HASH));
  assert.match(out.problem, /names the examples as a whole only, because #5 could not be read: gh failed/u);
  assert.equal(out.unparked, true);
});

// Write-off #64, #66 and #67 each waited about twelve hours on 2026-12-01 to
// 2026-12-03, parked for a second approval after their builds moved one
// example to a Keeps: line.
test("a spec whose build moved an approved example to Keeps goes back to Todo without asking", () => {
  const two = spec("feature").replace(EXAMPLES, `${EXAMPLES}\n\n### E2: subtotal\n\n- Observe: the box shows 4`);
  const record = { body: approvalRecord(examplesHash(two), two), author_association: "OWNER" };
  const dropped = fake({ comments: [record] });
  assert.equal(specApproval(at, dropped.deps).state, "ready");
  assert.deepEqual(dropped.calls, [["todo", 5]]);
  const changed = fake({ body: two.replace("shows 4", "shows 5"), comments: [record] });
  assert.equal(specApproval(at, changed.deps).state, "asked", "a changed example needs the owner");
});

test("a revise posts the owner's words for refine-spec and unparks", () => {
  const { calls, deps } = fake();
  const answer = JSON.stringify({ decisions: ["revise"], text: "E1 shows the count" });
  const out = decideApproval({ ...at, question: "q", hash: HASH, answer }, deps);
  assert.equal(out.approved, false);
  assert.deepEqual(calls, [
    ["answer", 5, "E1 shows the count"],
    ["unpark", 5],
  ]);
});

test("an approval whose words fail to post still unparks the approved issue", () => {
  const { calls, deps } = fake();
  deps.answer = () => {
    throw new Error("gh failed");
  };
  const answer = JSON.stringify({ decisions: ["approve"], text: "name the button Go" });
  const out = decideApproval({ ...at, question: "q", hash: HASH, answer }, deps);
  assert.equal(out.unparked, true);
  assert.match(out.problem, /the owner's words did not reach the issue: gh failed/u);
  assert.deepEqual(calls.at(-1), ["unpark", 5]);
});

test("an approval whose record fails leaves the park on for reask", () => {
  const { calls, deps } = fake();
  deps.comment = () => {
    throw new Error("gh failed");
  };
  const answer = JSON.stringify({ decisions: ["approve"], text: "" });
  assert.throws(() => decideApproval({ ...at, question: "q", hash: HASH, answer }, deps), /gh failed/u);
  assert.deepEqual(calls, []);
});
