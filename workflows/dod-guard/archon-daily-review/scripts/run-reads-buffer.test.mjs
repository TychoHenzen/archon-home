import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import { processRunner } from "../../archon-pbi/scripts/discoveries.mjs";
import { collectionBudget } from "./collection-budget.mjs";
import { runsListed } from "./run-reads.mjs";

test("the budgeted production run listing is read whole past processRunner's 64 MiB", () => {
  const size = 70 * 1024 * 1024;
  const print = `process.stdout.write(JSON.stringify({runs: [{payload: "x".repeat(${size})}]}))`;
  const run = processRunner();
  const budgeted = collectionBudget().run((command, args, options) => {
    assert.equal(command, "archon");
    assert.deepEqual(args.slice(0, 2), ["workflow", "runs"]);
    return run(process.execPath, ["-e", print], options);
  });
  const [entry] = runsListed(budgeted, [], 400);
  assert.equal(entry.payload.length, size);
});
