import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDecisions, COMBINED_BODY_LIMIT, ITEM_LIMIT } from "./decisions.mjs";
import { issueTextOf } from "./issue-text.mjs";
import { DROP, FILE, QUEUE, TRACK } from "./testing/decisions.mjs";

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
