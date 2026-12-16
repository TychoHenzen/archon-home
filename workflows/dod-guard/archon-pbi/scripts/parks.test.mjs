import assert from "node:assert/strict";
import { test } from "node:test";
import { awaitedOf, heldPark, holdOf, refTarget, stuckPark, waitingPark, waitPark } from "./parks.mjs";

// #481's hold quoted a stage's whole report, commit hashes and every tier's
// attempt included.
test("a hold comment quotes a long report cut short at a word", () => {
  for (const park of [heldPark, stuckPark]) {
    const { blocked } = park(`${"word ".repeat(200)}end`);
    assert.ok(blocked.length < 450, `${blocked.length} characters`);
    assert.match(blocked, /word \.\.\. \(the run's log has the rest\)$/u);
  }
  assert.equal(holdOf("someone else's park"), null);
});

test("a wait park names the issue it waits for, and only such a park reads back as a wait", () => {
  const park = waitPark("#482", "Item 2 builds on\nthe box record #482 adds.");
  assert.equal(park.blocked, "The workflow waits for #482 to close: Item 2 builds on the box record #482 adds.");
  assert.match(park.unblocks_when, /^#482 closes\. .*No question is asked/u);
  assert.deepEqual(awaitedOf(park.blocked), { on: "#482", reason: "Item 2 builds on the box record #482 adds." });
  assert.equal(awaitedOf(waitPark("o/other#7", "r").blocked).on, "o/other#7");
  assert.equal(awaitedOf(waitingPark("Wait for #4 to close?").blocked), null);
  assert.equal(awaitedOf("Issue #500 waits for #482 to close"), null);
});

test("refTarget reads a waited-for issue against the root's repository", () => {
  assert.deepEqual(refTarget("#482", "o/r"), { repository: "o/r", number: 482 });
  assert.deepEqual(refTarget("o/other#7", "o/r"), { repository: "o/other", number: 7 });
  assert.throws(() => refTarget("482", "o/r"), /not an issue reference/u);
});

test("the park that holds an asked issue quotes the question and says where to answer it", () => {
  const park = waitingPark("Should the\nrename keep the old name?");
  assert.equal(park.blocked, "The workflow is waiting for your answer to this question: Should the rename keep the old name?");
  assert.match(park.unblocks_when, /archon workflow attention/u);
  assert.doesNotMatch(park.blocked, /\n/u);
});
