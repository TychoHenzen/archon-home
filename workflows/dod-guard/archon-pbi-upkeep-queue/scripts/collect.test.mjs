import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { collectCommand } from "./collect.mjs";

test("the production status callback checks competing upkeep runs before reading alerts", (t) => {
  const prior = process.env.WORKFLOW_ID;
  const workflow = "pbi-upkeep-queue";
  const dir = scratch(t);
  process.env.WORKFLOW_ID = "current";
  t.after(() => {
    if (prior === undefined) delete process.env.WORKFLOW_ID;
    else process.env.WORKFLOW_ID = prior;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(childProcess, "spawnSync", (file, args) => {
    assert.equal(file, "archon");
    assert.deepEqual(args, ["workflow", "status", "--json"]);
    const runs = [{ id: "another", workflow_name: workflow, status: "running" }];
    return { status: 0, stdout: JSON.stringify({ runs }), stderr: "" };
  });
  syncBuiltinESMExports();
  const result = JSON.parse(collectCommand({ dir, workflow, repository: "o/r" }));
  assert.equal(result.state, "busy");
  assert.match(result.reason, /another/);
});
