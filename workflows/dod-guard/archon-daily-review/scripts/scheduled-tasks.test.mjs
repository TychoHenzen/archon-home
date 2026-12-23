import assert from "node:assert/strict";
import { test } from "node:test";
import { readTasks, taskNameOf } from "./scheduled-tasks.mjs";

const replying = (reply) => () => reply;
const said = (stdout, status = 0) => replying({ status, stdout, stderr: "" });

test("Archon's task for a binding is named after the binding", () => {
  assert.equal(taskNameOf("dod-guard-pbi-dispatch"), "Archon-dod-guard-pbi-dispatch");
});

test("the tasks read as PowerShell lists them, one or several", () => {
  const several = JSON.stringify([
    { name: "Archon-a-pbi-dispatch", state: "Ready" },
    { name: "Archon-b-pbi-dispatch", state: "Disabled" },
  ]);
  assert.deepEqual(readTasks({ spawn: said(several), platform: "win32" }), [
    { name: "Archon-a-pbi-dispatch", enabled: true },
    { name: "Archon-b-pbi-dispatch", enabled: false },
  ]);
  // ConvertTo-Json writes a single task as an object, not an array.
  const single = JSON.stringify({ name: "Archon-a-pbi-dispatch", state: "Disabled" });
  assert.deepEqual(readTasks({ spawn: said(single), platform: "win32" }), [
    { name: "Archon-a-pbi-dispatch", enabled: false },
  ]);
  assert.deepEqual(readTasks({ spawn: said(""), platform: "win32" }), []);
});

test("tasks that cannot be read are null, off Windows and when PowerShell fails", () => {
  const never = () => assert.fail("PowerShell must not run off Windows");
  assert.equal(readTasks({ spawn: never, platform: "linux" }), null);
  assert.equal(readTasks({ spawn: said("", 1), platform: "win32" }), null);
  assert.equal(readTasks({ spawn: said("not json"), platform: "win32" }), null);
});
