import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDecisions, issueTextOf } from "./decisions.mjs";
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
  const split = [{ ...FILE, refs: ["12/100/0"] }, { ...FILE, key: "second-cleanup", refs: ["12/100/1"] }, TRACK];
  assert.deepEqual(check(split), [
    "retry-flag-comment, second-cleanup each file a housekeeping issue in o/r; file one there that names every item",
  ]);
  const apart = [{ ...FILE, refs: ["12/100/0"] }, { ...FILE, key: "pack-cleanup", refs: ["12/100/1"], repository: "TychoHenzen/archon-home" }];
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
