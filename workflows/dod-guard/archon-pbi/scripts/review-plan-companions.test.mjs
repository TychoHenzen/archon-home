import assert from "node:assert/strict";
import { test } from "node:test";
import { discardUidCompanions } from "./review-plan-companions.mjs";

const source = { slot: "file:Game/Role.cs" };
const criterion = { slot: "criterion:1" };
const companion = { slot: "file:Game/Role.cs.uid" };

test("does not settle duplicates, missing coverage or unrelated generated rows", () => {
  for (const plan of [
    [source, source, criterion, companion],
    [source, criterion, companion, companion],
    [source, companion],
    [source, criterion, companion, { slot: "file:Game/NoSource.cs.uid" }],
    [source, criterion, companion, { slot: "file:Game/Role.cs.import" }],
    [source, criterion, companion, { slot: "criterion:9" }],
  ]) {
    const before = [...plan];
    assert.deepEqual(discardUidCompanions(plan, [source, criterion]), []);
    assert.deepEqual(plan, before);
  }
});
