import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDecisions, COMBINED_BODY_LIMIT, ITEM_LIMIT } from "./decisions.mjs";
import { issueTextOf } from "./issue-text.mjs";
import { DROP, FILE, QUEUE, TRACK, WIDE } from "./testing/decisions.mjs";

const check = (decisions) => checkDecisions(QUEUE, decisions, issueTextOf(QUEUE));

test("checkDecisions wants every ref decided once and each outcome complete", () => {
  assert.deepEqual(check([FILE, TRACK]), []);
  assert.deepEqual(check([FILE]), ["no decision covers 15/200/0"]);
  assert.deepEqual(check([FILE, { ...TRACK, refs: ["15/200/0", "12/100/0"] }]), ["12/100/0 is decided by both retry-flag-comment and known-sync-gap"]);
  assert.deepEqual(check([FILE, { ...TRACK, key: "retry-flag-comment" }]), ["retry-flag-comment: the key is used twice"]);
  assert.deepEqual(check([FILE, { ...TRACK, issue: 0 }]), ["known-sync-gap: a tracked discovery needs the open issue's number"]);
  assert.deepEqual(check([{ ...FILE, idea: " " }, TRACK]), ["retry-flag-comment: a filed discovery needs its idea and context"]);
  assert.deepEqual(check([FILE, { ...TRACK, refs: ["15/200/0", "9/9/9"] }]), ["known-sync-gap: 9/9/9 is not in the queue"]);
  assert.match(check([{ ...FILE, key: "Bad Key" }, TRACK])[0], /key must be 3 to 81 lowercase/u);
  assert.deepEqual(check("nope"), ["decisions.json has no decisions list"]);
});

// A key that is not text read as "undefined", "null" or its digits, and
// those match the key pattern.
test("checkDecisions refuses a key that is missing, null or a number", () => {
  const keyless = { ...FILE };
  delete keyless.key;
  for (const bad of [keyless, { ...FILE, key: null }, { ...FILE, key: 123 }]) {
    const problems = check([bad, TRACK]);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], /key must be 3 to 81 lowercase/u);
  }
});

// On 2026-12-01 to 2026-12-04 discovery filed every small write-off finding
// as an issue of its own, and some were defects of dod-guard or the Archon
// pack filed on the game's board.
test("a kept record names its kind and one of three repositories, and a run files one housekeeping issue in each", () => {
  assert.deepEqual(check([{ ...FILE, kind: "" }, TRACK]), ["retry-flag-comment: kind must be one of player, housekeeping"]);
  assert.deepEqual(check([FILE, { ...TRACK, repository: "o/other" }]), [
    'known-sync-gap: repository must be one of o/r, TychoHenzen/dod-guard, TychoHenzen/archon-home, not "o/other"',
  ]);
  assert.deepEqual(check([FILE, { ...TRACK, repository: "tychohenzen/DOD-GUARD" }]), []);
  assert.deepEqual(check([FILE, DROP]), [], "a drop needs neither");
  // A housekeeping filing lists an item for each of its refs.
  const filing = (key, ref, extra = {}) => {
    const items = FILE.items.filter((item) => item.refs[0] === ref);
    return { ...FILE, key, refs: [ref], items, ...extra };
  };
  const split = [filing("retry-flag-comment", "12/100/0"), filing("second-cleanup", "12/100/1"), TRACK];
  assert.deepEqual(check(split), [
    "retry-flag-comment, second-cleanup each file a housekeeping issue in o/r; file one there that names every item",
  ]);
  const pack = filing("pack-cleanup", "12/100/1", { repository: "TychoHenzen/archon-home" });
  const apart = [filing("retry-flag-comment", "12/100/0"), pack];
  assert.deepEqual(check([...apart, TRACK]), [], "one housekeeping issue in each repository");
  const players = [{ ...FILE, kind: "player", refs: ["12/100/0"] }, { ...FILE, kind: "player", key: "second-defect", refs: ["12/100/1"] }];
  assert.deepEqual(check([...players, TRACK]), [], "a defect a player notices gets its own issue");
});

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

// The script cannot cut an item to fit, so each item is checked whole, and a
// filing's items must cover its refs exactly, or a record could be filed twice
// or never.
test("a housekeeping filing lists its items, each whole, and covers exactly its refs", () => {
  const [first, second] = FILE.items;
  const only = (problems, pattern) => assert.match(problems[0], pattern);
  const items = (...list) => check([{ ...FILE, items: list }, TRACK]);
  only(items(), /^retry-flag-comment: a housekeeping filing needs its items/u);
  only(check([{ ...FILE, items: undefined }, TRACK]), /needs its items/u);
  only(items(first, { refs: [], text: "x" }), /every item needs the refs it covers and its text/u);
  only(items(first, { refs: second.refs, text: " " }), /every item needs the refs it covers and its text/u);
  only(items(first), /the items' refs must be the filing's refs, each in exactly one item/u);
  only(items(first, second, first), /each in exactly one item/u);
  const long = { refs: second.refs, text: "x".repeat(ITEM_LIMIT + 1) };
  const over = `an item is ${ITEM_LIMIT + 1} characters, over the ${ITEM_LIMIT} one item may take: state it shorter`;
  assert.deepEqual(items(first, long), [`retry-flag-comment: ${over}`]);
  assert.deepEqual(items(first, { refs: second.refs, text: "x".repeat(ITEM_LIMIT) }), []);
  assert.deepEqual(check([{ ...FILE, context: "" }, TRACK]), [], "a combined issue lists its items, not a context");
  only(check([{ ...FILE, kind: "player", context: "" }, TRACK]), /needs its idea and context/u);
});

test("a combined housekeeping issue whose own text leaves no room for an item is refused, not cut", () => {
  const problems = check([{ ...FILE, idea: "x".repeat(COMBINED_BODY_LIMIT) }, TRACK]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^retry-flag-comment: the issue is \d+ characters with only its first item, over /u);
  assert.match(problems[0], /over the 4000 a combined housekeeping issue may take/u);
  assert.match(problems[0], /: shorten its idea, context and questions$/u);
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

test("a body that fits whole keeps every item, and a player's issue is not cut", () => {
  const { queue, filing, refs } = WIDE(3, 300);
  assert.deepEqual(issueTextOf(queue)(filing).refs, refs);
  const player = issueTextOf(queue)({ ...filing, kind: "player", context: "c".repeat(5000) });
  assert.deepEqual([player.refs, player.body.length > COMBINED_BODY_LIMIT], [refs, true]);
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
  assert.ok(!made.body.includes(stays), "one that did not fit stays on the split issue");
});
