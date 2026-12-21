import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { answerBody } from "./answers.mjs";
import { waitingPark } from "./parks.mjs";
import { EPIC_LABEL, SPLIT } from "./epic.mjs";
import { processRunner } from "./discoveries.mjs";
import { answeredRounds, answersText, nextQuestion, questionsShown, readIssue, recordAnswers, specGate } from "./questions.mjs";
import { planOfPark } from "./reask.mjs";
import { isSpecQuestion, specQuestion } from "./spec.mjs";

const { recordPrefix } = await importDodGuard("lib", "comment-record.mjs");

const EXAMPLES = "## Examples\n\n### E1: total\n\n- Observe: the box shows 12";
const CRITERIA = "## Acceptance criteria\n\n- [ ] E1: the box shows 12";
const ABOUT_TOTALS =
  "The order screen has a box in its corner that is empty today. This issue fills it, so that a customer sees a number before they pay. " +
  "The request does not say which number.";
const ABOUT_IRONMAN =
  "Ironman is the mode where the game saves over the same slot after every day, so a player cannot reload an earlier day. " +
  "This issue adds it, and the request does not say whether a player can leave it.";
const Q1 = [
  "### Q1: Should the box show the total or the count?",
  "",
  ABOUT_TOTALS,
  "",
  "- `total` The total: the box shows 12, the sum of the prices.",
  "- `count` The count: the box shows 3, the number of items.",
  "",
  "Recommended: `total`, because the request asks what the order costs.",
].join("\n");
const Q2 = [
  "### Q2: Can a player switch ironman off partway through a run?",
  "",
  ABOUT_IRONMAN,
  "",
  "- `locked` Locked for the run: it stays on until the run ends.",
  "- `toggle` Can switch off: the pause menu turns it off for good.",
  "",
  "Recommended: `locked` (medium confidence), because a player would switch it off just to be rescued.",
].join("\n");
const QUESTIONS = `## Questions for the owner\n\n${Q1}\n\n${Q2}`;
const spec = (questions = "") =>
  `<!-- archon:spec kind=feature -->\n\n## Request\n\nx\n\n${EXAMPLES}\n\n${CRITERIA}\n\n${questions}\n\n## Out of scope\n\n- y\n`;
const chore = "<!-- archon:spec kind=chore -->\n\n## Goal\n\nx\n\n## Acceptance criteria\n\n- [ ] `npm run lint` exits 0\n";

// Records every write, and reads back the issue it is given.
function fake({ body = spec(), comments = [], labels = [], waits = [], todo = () => {}, asked = { asked: true, parked: true, problem: "" } } = {}) {
  const calls = [];
  const deps = {
    read: () => ({ title: "Totals", body, comments, labels }),
    waits: () => waits,
    todo: (repository, issue) => {
      calls.push(["todo", issue]);
      todo();
    },
    pause: (milliseconds) => calls.push(["pause", milliseconds]),
    ask: (args) => {
      calls.push(["ask", args.issue, args.question]);
      return asked;
    },
    answer: (repository, issue, question, text) => calls.push(["answer", issue, question, text]),
    park: ({ action, issue }) => {
      calls.push([action, issue]);
      return { ok: true };
    },
  };
  return { calls, deps };
}

const at = { repository: "o/r", issue: 5, cwd: "." };
const answeredRound = { body: answerBody(specQuestion(5, 2), "- Q1: **The total**") };

test("a spec with no questions goes straight to Todo, and the owner is never asked", () => {
  for (const body of [chore, spec()]) {
    const { calls, deps } = fake({ body });
    assert.deepEqual(specGate(at, deps), { state: "ready", blocked: "", problem: "" });
    assert.deepEqual(calls, [["todo", 5]]);
  }
});

test("a spec with questions parks the issue and asks them in one round", () => {
  const { calls, deps } = fake({ body: spec(QUESTIONS) });
  assert.deepEqual(specGate(at, deps), { state: "asked", blocked: "", problem: "" });
  assert.deepEqual(calls, [["ask", 5, specQuestion(5, 2)]]);
});

// Write-off #60 reached Todo on 2026-12-04 as one spec labelled Effort 13,
// because this step moved every finished spec, whatever its size.
test("an epic refine-spec split stays where it is, and the owner is not asked about it", () => {
  const split = { body: `${recordPrefix(SPLIT)}\n\n- o/r#7 slice`, author_association: "OWNER" };
  const { calls, deps } = fake({ body: spec(QUESTIONS), labels: [EPIC_LABEL], comments: [split] });
  assert.deepEqual(specGate(at, deps), { state: "split", blocked: "", problem: "" });
  assert.deepEqual(calls, []);
});

// Write-off #94, #96 and #98 reached Todo on 2026-12-04 linked behind
// milestones nobody had refined yet, and their questions went to the owner.
// Whatever the body holds, a spec behind such work waits where it is.
test("a spec linked behind work that is not next to build waits, and nobody is asked", () => {
  for (const body of [spec(), spec(QUESTIONS), "## Outcome\n\nx"]) {
    const { calls, deps } = fake({ body, waits: ["#58", "o/other#3"] });
    assert.deepEqual(specGate(at, deps), { state: "waits", blocked: "", problem: "", waits_for: "#58, o/other#3" });
    assert.deepEqual(calls, []);
  }
});

test("an epic that was not split is blocked, and neither goes to Todo nor to the owner", () => {
  for (const body of [spec(), spec(QUESTIONS)]) {
    const { calls, deps } = fake({ body, labels: ["enhancement", EPIC_LABEL] });
    assert.match(specGate(at, deps).blocked, /#5 is labelled Effort 13 - Epic, but refine-spec did not split it/u);
    assert.deepEqual(calls, []);
  }
});

test("a spec with no marker, no criteria, no examples, a failed Todo or a failed ask is blocked", () => {
  assert.match(specGate(at, fake({ body: "## Outcome\n\nx" }).deps).blocked, /no archon:spec marker/u);
  const bare = fake({ body: "<!-- archon:spec kind=chore -->\n\n## Goal\n\nx\n" });
  assert.match(specGate(at, bare.deps).blocked, /no checkbox under ## Acceptance criteria/u);
  assert.deepEqual(bare.calls, []);
  const unexampled = fake({ body: `<!-- archon:spec kind=bug -->\n\n${CRITERIA}\n` });
  assert.match(specGate(at, unexampled.deps).blocked, /no ## Examples/u);
  const refused = () => {
    throw new Error("no Project");
  };
  assert.match(specGate(at, fake({ todo: refused }).deps).blocked, /could not be set to Todo: no Project/u);
  const unasked = { asked: false, parked: false, problem: "park failed" };
  const failedAsk = fake({ body: spec(QUESTIONS), asked: unasked });
  assert.match(specGate(at, failedAsk.deps).blocked, /could not be asked: park failed/u);
});

const MEMORY =
  "setting item 350217593 to Todo failed: project-status failed: fatal error: runtime: cannot allocate memory";

// A move that throws each of `failures` in turn and then succeeds.
const failing = (...failures) => () => {
  if (failures.length > 0) {
    throw new Error(failures.shift());
  }
};
const gateOf = (todo) => {
  const { calls, deps } = fake({ todo });
  return { gate: specGate(at, deps), calls };
};

test("E1: running out of memory once does not stop a finished spec", () => {
  const { gate, calls } = gateOf(failing(MEMORY));
  assert.deepEqual(gate, { state: "ready", blocked: "", problem: "" });
  assert.deepEqual(calls, [["todo", 5], ["pause", 2000], ["todo", 5]]);
});

test("E2: a lost connection or a failing GitHub server does not stop it either", () => {
  const passing = [
    "setting item 1 to Todo failed: project-status failed: gh: HTTP 502",
    'reading #5 failed: Get "https://api.github.com/x": net/http: TLS handshake timeout',
  ];
  for (const failure of passing) {
    const { gate, calls } = gateOf(failing(failure));
    assert.equal(gate.state, "ready", failure);
    assert.equal(calls.filter(([name]) => name === "todo").length, 2);
  }
});

test("E3: a shortage that does not pass blocks after five tries, with the error", () => {
  const { gate, calls } = gateOf(failing(MEMORY, MEMORY, MEMORY, MEMORY, MEMORY, MEMORY));
  assert.equal(gate.state, "blocked");
  assert.equal(gate.blocked, `#5's spec is ready, but its Status could not be set to Todo: ${MEMORY}`);
  assert.equal(calls.filter(([name]) => name === "todo").length, 5);
  assert.deepEqual(
    calls.filter(([name]) => name === "pause").map(([, milliseconds]) => milliseconds),
    [2000, 8000, 30000, 60000],
  );
});

test("a failure that will not pass blocks on the first try and names its cause", () => {
  const lasting = [
    "setting item 1 to Todo failed: project-status failed: gh: Resource not accessible by integration (HTTP 403)",
    "o/r has no single linked GitHub Project: exit 1",
  ];
  for (const failure of lasting) {
    const { gate, calls } = gateOf(failing(failure));
    assert.ok(gate.blocked.includes(failure), gate.blocked);
    assert.deepEqual(calls, [["todo", 5]]);
  }
});

// refine-spec learns every fault from one stop, and the owner is never shown
// a question that cannot be answered with one tap.
test("questions that break the format are blocked with every fault, and nobody is asked", () => {
  const broken = Q1.replace("`count` The count", "`Count Them` The count").replace("Recommended: `total`", "Recommended: `sum`");
  const { calls, deps } = fake({ body: spec(`## Questions for the owner\n\n${broken}`) });
  const { state, blocked } = specGate(at, deps);
  assert.equal(state, "blocked");
  assert.match(blocked, /questions for the owner cannot be asked as written/u);
  assert.match(blocked, /`Count Them` must be lowercase words/u);
  assert.match(blocked, /recommends `sum`, which is not one of its options/u);
  assert.deepEqual(calls, []);
});

// The owner's answer comment was followed on the pass that left these
// questions, so the direction sends refine-spec back to it rather than to
// its own recommendations.
test("questions left after the owner's one round are blocked with a direction to follow the answers", () => {
  const { calls, deps } = fake({ body: spec(QUESTIONS), comments: [answeredRound] });
  const { state, blocked } = specGate(at, deps);
  assert.equal(state, "blocked");
  assert.match(blocked, /refine-spec left Q1, Q2 for the owner on #5, but the owner already answered its one round/u);
  assert.match(blocked, /follow the owner's answers in the answer comment on the issue/u);
  assert.deepEqual(calls, []);
});

test("a second round is stopped on the round limit before any fault in its format", () => {
  const broken = Q1.replace("Recommended: `total`", "Recommended: `sum`");
  const { deps } = fake({ body: spec(`## Questions for the owner\n\n${broken}`), comments: [answeredRound] });
  const { blocked } = specGate(at, deps);
  assert.match(blocked, /already answered its one round/u);
  assert.doesNotMatch(blocked, /cannot be asked as written/u);
});

test("only answers to spec questions count as a round", () => {
  const other = { body: answerBody("Should the rename keep the old name?", "Yes") };
  assert.equal(answeredRounds([other, { body: "a plain comment" }]), 0);
  assert.equal(answeredRounds([other, answeredRound]), 1);
});

test("a lost spec question is asked again from its park, still a spec question", () => {
  const plan = planOfPark({ ...waitingPark(specQuestion(5, 2)), unblocksWhen: "" });
  assert.equal(plan.act, "ask");
  assert.equal(isSpecQuestion(plan.question), true);
});

const dirOf = () => mkdtempSync(join(tmpdir(), "pbi-questions-"));
const shown = (body = spec(QUESTIONS)) => {
  const dir = dirOf();
  const out = questionsShown({ ...at, question: specQuestion(5, 2), dir }, fake({ body }).deps);
  return { dir, out };
};
const pick = (decision, text = "") => JSON.stringify({ decision, text });

test("the question node saves the questions the body holds, or reports none left to ask", () => {
  const { dir, out } = shown();
  assert.deepEqual(out, { kind: "questions", text: specQuestion(5, 2), count: 2 });
  const saved = JSON.parse(readFileSync(join(dir, "questions.json"), "utf8"));
  assert.deepEqual(
    saved.questions.map(({ id }) => id),
    ["Q1", "Q2"],
  );
  assert.equal(shown(spec()).out.kind, "settled");
  assert.equal(shown(spec(`## Questions for the owner\n\n${Q1.replace("?", ".")}`)).out.kind, "settled");
});

// A wait must end its loop pass, so each pass keeps the answer the pass
// before it waited for.
test("each pass keeps the previous answer and shows the next question, then ends the loop", () => {
  const { dir } = shown();
  const first = nextQuestion({ dir, answer: "" });
  assert.equal(first.state, "ask");
  assert.equal(
    first.text,
    `r #5 "Totals"\nhttps://github.com/o/r/issues/5\n\nQuestion 1 of 2\n\nShould the box show the total or the count?\n\n${ABOUT_TOTALS}`,
  );
  assert.deepEqual(
    first.options.map(({ id }) => id),
    ["total", "count"],
  );
  assert.deepEqual(first.recommendation, { option: "total", why: "Because the request asks what the order costs." });
  const second = nextQuestion({ dir, answer: pick("total") });
  assert.match(second.text, /Question 2 of 2\n\nCan a player switch ironman off partway through a run\?\n\nIronman is the mode/u);
  assert.equal(second.recommendation.confidence, "medium");
  assert.equal(nextQuestion({ dir, answer: pick("other", " Ask me again later. ") }).state, "done");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "answers.json"), "utf8")), [
    { id: "Q1", decision: "total", text: "" },
    { id: "Q2", decision: "other", text: "Ask me again later." },
  ]);
});

test("an unreadable answer is kept as no choice, so refine-spec decides that question", () => {
  const { dir } = shown();
  nextQuestion({ dir, answer: "" });
  nextQuestion({ dir, answer: "not json" });
  const saved = JSON.parse(readFileSync(join(dir, "questions.json"), "utf8"));
  const answers = JSON.parse(readFileSync(join(dir, "answers.json"), "utf8"));
  assert.match(answersText(saved, answers), /^- Q1, "Should the box show the total or the count\?": not answered\.$/mu);
});

test("every answer goes on the issue in one comment, then the park comes off", () => {
  const { dir } = shown();
  nextQuestion({ dir, answer: "" });
  nextQuestion({ dir, answer: pick("total", "and round it") });
  nextQuestion({ dir, answer: pick("other", "Let them, but end ironman for good.") });
  const { calls, deps } = fake();
  assert.deepEqual(recordAnswers({ ...at, question: specQuestion(5, 2), dir }, deps), {
    answered: true,
    unparked: true,
    problem: "",
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ["unpark", 5]);
  const [kind, issue, question, text] = calls[0];
  assert.deepEqual([kind, issue, question], ["answer", 5, specQuestion(5, 2)]);
  assert.equal(
    text,
    [
      '- Q1, "Should the box show the total or the count?": **The total**, meaning the box shows 12, the sum of the prices. The owner added: "and round it"',
      '- Q2, "Can a player switch ironman off partway through a run?": **Other**, in the owner\'s words: "Let them, but end ironman for good."',
    ].join("\n"),
  );
});

test("with nothing to ask, only the park comes off, and a park that stays on is reported", () => {
  const { dir } = shown(spec());
  const { calls, deps } = fake();
  deps.park = ({ action, issue }) => {
    calls.push([action, issue]);
    return { ok: false, problem: "gh failed" };
  };
  assert.deepEqual(recordAnswers({ ...at, question: "q", dir }, deps), {
    answered: false,
    unparked: false,
    problem: "gh failed",
  });
  assert.deepEqual(calls, [["unpark", 5]]);
});

// reask.mjs asks a parked question again, so answers that never reached the
// issue are asked again rather than lost behind a lifted park.
test("answers that fail to post leave the park on", () => {
  const { dir } = shown();
  nextQuestion({ dir, answer: "" });
  const { calls, deps } = fake();
  deps.answer = () => {
    throw new Error("gh failed");
  };
  assert.throws(() => recordAnswers({ ...at, question: "q", dir }, deps), /gh failed/u);
  assert.deepEqual(calls, []);
});

// The gate's own read of the issue, through the shared runner over a spawn that gives `replies` in order.
function readThrough(...replies) {
  const calls = [];
  const waits = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    return replies[calls.length - 1];
  };
  const run = processRunner({ spawn, pauses: [2000, 8000, 30000, 60000], pause: (ms) => waits.push(ms) });
  return { calls, waits, read: () => readIssue("o/r", 5, run) };
}

const NO_MEMORY = { status: 1, stdout: "", stderr: "fatal error: runtime: cannot allocate memory\n" };
const ISSUE = { status: 0, stdout: JSON.stringify({ title: "Totals", body: "the body", labels: [{ name: "spec" }] }), stderr: "" };
const COMMENTS = { status: 0, stdout: "[[]]", stderr: "" };

test("E1: the gate's read of the issue that ran out of memory once goes on with the real issue", () => {
  const { calls, waits, read } = readThrough(NO_MEMORY, ISSUE, COMMENTS);

  assert.deepEqual(read(), { title: "Totals", body: "the body", labels: ["spec"], comments: [] });
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [2000]);
});

test("E3: the gate's read that ran out of memory on all five tries names the shortage", () => {
  const { calls, waits, read } = readThrough(NO_MEMORY, NO_MEMORY, NO_MEMORY, NO_MEMORY, NO_MEMORY);

  assert.throws(read, ({ message }) => {
    assert.equal(message, "reading #5 failed: fatal error: runtime: cannot allocate memory");
    return true;
  });
  assert.equal(calls.length, 5);
  assert.deepEqual(waits, [2000, 8000, 30000, 60000]);
});

test("a read the gate makes that will not pass fails on the first try with gh's own message", () => {
  const notFound = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" };
  const { calls, waits, read } = readThrough(notFound, ISSUE);

  assert.throws(read, /reading #5 failed: gh: Not Found \(HTTP 404\)/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});
