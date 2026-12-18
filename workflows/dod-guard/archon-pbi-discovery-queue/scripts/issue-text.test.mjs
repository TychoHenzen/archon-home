import assert from "node:assert/strict";
import { test } from "node:test";
import { COMBINED_BODY_LIMIT, PLAYER_BODY_LIMIT, PLAYER_PART_LIMITS } from "./decisions.mjs";
import { issueTextOf } from "./issue-text.mjs";
import { FILE, PLAYER, QUEUE, WIDE } from "./testing/decisions.mjs";

test("a filed discovery is laid out for refinement, with its markers and where it came from", () => {
  const { title, body, problem } = issueTextOf(QUEUE)(FILE);
  assert.equal(problem, "");
  assert.equal(title, "Housekeeping: sync comments");
  assert.match(body, /^<!-- pbi-discovery 12\/100\/0 -->\n<!-- pbi-discovery 12\/100\/1 -->\n## Idea\n/u);
  assert.match(body, /\n### Not a section\n/u);
  assert.match(body, /Found by #12 \(pbi-build-queue run run-100\), and checked against main at abc123/u);
  assert.match(body, /This is the combined housekeeping issue: nothing in it changes what a player or user sees\./u);
  assert.match(body, /\n## Open questions\n\n- \(Low\) Rename or remove the flag\?$/u);
  assert.doesNotMatch(issueTextOf(QUEUE)({ ...FILE, kind: "player" }).body, /combined housekeeping/u);
});

// E1: #134 was filed at 10773 characters, too long for refinement to quote.
test("E1: a combined issue holds the leading items that fit 4000 characters, whole, and names their records", () => {
  const { queue, items, filing, refs } = WIDE(16);
  assert.ok(items.map(({ text }) => text).join("").length > 8000, "the records run past the 8000 of a refined body");
  const made = issueTextOf(queue)(filing);
  assert.equal(made.problem, "");
  assert.ok(made.body.length <= COMBINED_BODY_LIMIT, `the body is ${made.body.length} characters`);
  const fitted = items.filter(({ text }) => made.body.includes(`- ${text}\n`));
  assert.ok(fitted.length >= 3 && fitted.length < items.length, `${fitted.length} items fit`);
  assert.deepEqual(fitted, items.slice(0, fitted.length), "the items that fit are the first ones, whole, in order");
  assert.deepEqual(made.refs, refs.slice(0, fitted.length));
  for (const left of refs.slice(fitted.length)) {
    assert.ok(!made.body.includes(left), `${left} waits for a later run, so the body does not name it`);
  }
  const more = items.slice(0, fitted.length + 1);
  const next = issueTextOf(queue)({ ...filing, refs: refs.slice(0, more.length), items: more });
  assert.equal(next.refs.length, fitted.length, "the next item would not have fit, so none that fits was left out");
  assert.match(made.body, /Found by #12 \(pbi-build-queue run run-100\)/u);
  // Refinement quotes the body under `## Request` with a prefix on every line.
  const quoted = made.body.split("\n").map((line) => `> ${line}`).join("\n");
  assert.ok(8000 - quoted.length >= 3200, `the quote leaves ${8000 - quoted.length} characters for a spec of 3200`);
});

test("a body that fits whole keeps every item", () => {
  const { queue, filing, refs } = WIDE(3, 300);
  assert.deepEqual(issueTextOf(queue)(filing).refs, refs);
});

// E1: a player write-up over its limit is not filed, and its record waits.
test("E1: a player write-up over 4000 characters decides none of its records, and says how long it is", () => {
  const made = issueTextOf(QUEUE)(PLAYER(5200));
  assert.equal(made.problem, "");
  assert.deepEqual(made.refs, []);
  assert.deepEqual(made.tooLong, { length: 5200, limit: PLAYER_BODY_LIMIT });
});

test("Keeps: a player write-up at the limit is laid out whole, with its markers, sections and found-by line", () => {
  const decision = PLAYER(PLAYER_BODY_LIMIT, { questions: ["(Low) Which one?"] });
  const made = issueTextOf(QUEUE)(decision);
  assert.deepEqual([made.problem, made.refs, made.tooLong], ["", ["12/100/0"], undefined]);
  assert.match(made.body, /^<!-- pbi-discovery 12\/100\/0 -->\n## Idea\n\n.+\n\n## Context\n\nc+\n\nFound by #12 /u);
  assert.match(made.body, /by pbi-discovery-queue\.\n\n## Open questions\n\n- \(Low\) Which one\?$/u);
  assert.equal(made.body.length, PLAYER_BODY_LIMIT);
  const exact = issueTextOf(QUEUE)(PLAYER(PLAYER_BODY_LIMIT));
  assert.deepEqual([exact.body.length, exact.refs], [PLAYER_BODY_LIMIT, ["12/100/0"]]);
  assert.doesNotMatch(exact.body, /combined housekeeping/u);
});

// E3: the form's limits for each part leave room for the rest of the issue.
test("a write-up with every part at its limit, a full title and several records fits 4000 characters", () => {
  const refs = ["12/100/0", "12/100/1", "15/200/0"];
  const questions = ["q".repeat(PLAYER_PART_LIMITS.questions - 2)];
  const full = {
    ...PLAYER(PLAYER_BODY_LIMIT, { refs }),
    title: "t".repeat(200),
    idea: "i".repeat(PLAYER_PART_LIMITS.idea),
    context: "c".repeat(PLAYER_PART_LIMITS.context),
    questions,
  };
  const made = issueTextOf(QUEUE)(full);
  assert.ok(made.body.length <= PLAYER_BODY_LIMIT, `the body is ${made.body.length} characters`);
  assert.deepEqual(made.refs, refs);
});

// E4: the corrections move first, since no record waits for them, and only
// while the body still has room.
test("E4: corrections carried from a split issue follow the first item and precede the rest, while they fit", () => {
  const { queue, items, filing } = WIDE(16);
  const moving = (at) => ({ refs: [`9/9/${at}`], text: `Moved item ${at} ${"x".repeat(300)}`, from: 52 });
  const carried = Array.from({ length: 12 }, (_, at) => moving(at));
  const made = issueTextOf(queue)(filing, carried);
  assert.ok(made.body.length <= COMBINED_BODY_LIMIT);
  const count = made.moved.length;
  assert.ok(count >= 3 && count < carried.length, `${count} carried corrections fit`);
  assert.deepEqual(made.moved, carried.slice(0, count));
  assert.ok(made.body.includes(`- ${items[0].text}\n`), "the filing's first item always goes in");
  const heading = "\nMoved from #52, which was split before these corrections were added to it:\n\n- Moved item 0 ";
  assert.ok(made.body.includes(heading));
  for (const { refs } of made.moved) {
    assert.ok(made.body.includes(`<!-- pbi-discovery ${refs[0]} -->`), "a moved correction keeps its marker");
  }
  const stays = `<!-- pbi-discovery ${carried[count].refs[0]} -->`;
  assert.ok(!made.body.includes(stays), "one that did not fit is not listed in the body");
  assert.deepEqual(made.over, carried.slice(count), "and is handed back, for a comment on the new issue");
});

// A correction has no size limit, so one that is too long must not cost the
// shorter ones after it their place.
test("E4: a carried correction too long for the body is handed back, and the later ones still go in", () => {
  const { queue, filing } = WIDE(2);
  const correction = (at, text) => ({ refs: [`9/9/${at}`], text, from: 52 });
  const carried = [correction(0, "x".repeat(COMBINED_BODY_LIMIT)), correction(1, "Short."), correction(2, "Shorter.")];
  const made = issueTextOf(queue)(filing, carried);
  assert.equal(made.problem, "");
  assert.ok(made.body.length <= COMBINED_BODY_LIMIT);
  assert.deepEqual(made.moved, carried.slice(1));
  assert.deepEqual(made.over, carried.slice(0, 1));
  assert.ok(made.body.includes("\n- Short.\n- Shorter.\n"));
  assert.ok(!made.body.includes("<!-- pbi-discovery 9/9/0 -->"));
});

test("a filing with no corrections to carry hands back none", () => {
  const { queue, filing } = WIDE(3, 300);
  assert.deepEqual(issueTextOf(queue)(filing).over, []);
  const player = { ...filing, kind: "player" };
  assert.deepEqual(issueTextOf(queue)(player, [{ refs: ["9/9/0"], text: "t", from: 1 }]).over, []);
});
