import assert from "node:assert/strict";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { adviceBody, adviceOn } from "./advice.mjs";
import { heldPark, holdOf, waitingPark } from "./parks.mjs";
import { BUDGET_MS, reaskPlan, sweep } from "./reask.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");

const LONG = `review-pr stopped: ${"the check timed out ".repeat(30)}`.trim();
const owned = (id, body, association = "OWNER") =>
  ({ id, body, author_association: association });
const advice = (id, reason, association) =>
  owned(id, adviceBody(reason), association);
const parkComment = (id, { blocked, unblocks_when: unblocksWhen }) =>
  owned(id, renderParkedRecord({ blocked, unblocksWhen }));
const groups = [{ rootIssueNumber: 7 }];
const plan = (comments) => {
  const issues = [{ number: 7, state: "open", comments }];
  return reaskPlan({ groups, issues, asking: new Set() });
};

test("adviceOn reads the whole reason of each trusted advice comment", () => {
  const comments = [
    advice(5, "an older hold's"),
    parkComment(10, heldPark(LONG)),
    advice(11, LONG),
    advice(12, "a stranger's", "NONE"),
  ];
  assert.deepEqual(adviceOn(comments), [
    { id: 5, reason: "an older hold's" },
    { id: 11, reason: LONG },
  ]);
  assert.deepEqual(adviceOn(undefined), []);
  const [heading, marker] = adviceBody(LONG).split("\n\n");
  assert.equal(heading, "## Why the workflow held this issue");
  assert.equal(marker, "<!-- pbi-hold advice -->");
});

test("a quiet hold's retry quotes its advice and removes every one", () => {
  const park = parkComment(10, heldPark(LONG));
  const earlier = advice(9, "an earlier hold's");
  const retry = { number: 7, parkId: 10, act: "retry" };
  assert.deepEqual(plan([earlier, park, advice(11, LONG)]), [
    { ...retry, reason: LONG, adviceIds: [9, 11] },
  ]);
  const quoted = holdOf(heldPark(LONG).blocked).reason;
  assert.deepEqual(plan([earlier, park]), [
    { ...retry, reason: quoted, adviceIds: [9] },
  ]);
  const asked = parkComment(10, waitingPark("Which limit applies?"));
  assert.deepEqual(plan([asked, advice(11, LONG)]), [
    { number: 7, parkId: 10, act: "ask", question: "Which limit applies?" },
  ]);
});

// gh as the sweep's seams take it: `fails` names what throws.
function fakeGh(fails) {
  const calls = [];
  const call = (name, value) => {
    calls.push([name, value]);
    if (fails.includes(`${name} ${value}`)) {
      throw new Error("gh api failed:\nHTTP 502");
    }
  };
  const deps = {
    park: ({ issue }) => {
      call("unpark", issue);
      return { ok: true };
    },
    note: (repository, issue) => call("note", issue),
    drop: (repository, id) => call("drop", id),
    now: () => 0,
  };
  return { calls, deps };
}

test("the retry removes the advice once its note posts, and not before", () => {
  const steps = [7, 8, 9].map((number) => {
    const adviceIds = [number * 10, number * 10 + 1];
    return { number, parkId: 10, act: "retry", reason: "x", adviceIds };
  });
  const { calls, deps } = fakeGh(["note 8", "drop 90"]);
  const run = { plan: steps, repository: "o/r", cwd: ".", deadline: BUDGET_MS };
  const { retried, problems } = sweep(run, deps);
  assert.deepEqual(retried, [7, 8, 9]);
  const said = "gh api failed: HTTP 502";
  const stayed = "the comment with the hold's whole reason stayed";
  assert.deepEqual(problems, [
    `#8: released, but the note saying so was not posted: ${said}`,
    `#9: released, but ${stayed}: ${said}`,
  ]);
  const ids = calls.map(([name, value]) => `${name} ${value}`);
  assert.deepEqual(ids, [
    ...["unpark 7", "note 7", "drop 70", "drop 71", "unpark 8", "note 8"],
    ...["unpark 9", "note 9", "drop 90", "drop 91"],
  ]);
});
