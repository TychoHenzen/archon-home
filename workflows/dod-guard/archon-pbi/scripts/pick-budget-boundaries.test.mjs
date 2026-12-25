import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { headroomMb } from "../../archon-shared/scripts/memory.mjs";
import { liveRuns } from "./live-runs.mjs";
import { pickCommand } from "./pbi-pick.mjs";

const timedOut = () => Object.assign(new Error("blocking call exceeded its timeout"), { code: "ETIMEDOUT" });
const assertRemaining = (deadline) => assert.ok(deadline - Date.now() > 7 * 60_000);

test("headroomMb forwards its configured child timeout to PowerShell", () => {
  let timeout;
  const headroom = headroomMb({
    system: "win32",
    timeout: 1234,
    ask: (_exec, remaining) => { timeout = remaining; return "2048000"; },
  });
  assert.equal(headroom, 2000);
  assert.equal(timeout, 1234);
});

test("run status gives Archon only the remaining pick time", () => {
  let timeout;
  const deadline = Date.now() + 1200;
  const runs = liveRuns(process.cwd(), (_command, _args, options) => {
    timeout = options.timeout;
    return { status: 0, stdout: '{"runs":[]}', stderr: "", signal: null };
  }, deadline);
  assert.deepEqual(runs, []);
  assert.ok(timeout > 0 && timeout <= 1200);
});
const options = (dir, queue = "refine") => ({
  queue,
  workflow: `pbi-${queue}-queue`,
  repository: "owner/repo",
  dir,
  registry: join(dir, "plugins.json"),
  "pick-only": "true",
  ...(queue === "build" ? { "merge-limit": "3" } : { "todo-limit": "8" }),
});
const assertBusy = (result, dir) => {
  const picked = JSON.parse(result);
  assert.deepEqual([picked.state, picked.issue], ["busy", null]);
  assert.match(picked.reason, /pick ran out of time/u);
  const saved = JSON.parse(readFileSync(join(dir, "pick.json"), "utf8"));
  assert.deepEqual([saved.state, saved.issue], ["busy", null]);
};

test("E1: a memory setup timeout returns busy without choosing an issue", (t) => {
  const dir = scratch(t, "pbi-memory-timeout-");
  const result = pickCommand(options(dir), {
    memory: (_dir, _at, deadline) => {
      assertRemaining(deadline);
      throw timedOut();
    },
  });
  assertBusy(result, dir);
});

test("E2: a run-status timeout returns busy without choosing an issue", (t) => {
  const dir = scratch(t, "pbi-status-timeout-");
  const result = pickCommand(options(dir), {
    memory: () => null,
    status: (cwd, deadline) => {
      assertRemaining(deadline);
      return liveRuns(cwd, () => ({ error: timedOut(), status: null, stdout: "", stderr: "" }), deadline);
    },
  });
  assertBusy(result, dir);
});

for (const boundary of ["review-tool listing", "write-access check"]) {
  test(`E3/E4: a ${boundary} timeout returns busy without choosing the build issue`, (t) => {
    const dir = scratch(t, "pbi-proof-timeout-");
    const seams = {
      memory: () => null,
      choose: () => ({ state: "picked", issue: 42, reason: "Todo" }),
      ...(boundary === "review-tool listing"
        ? {
            probe: (_repo, { deadline }) => { assertRemaining(deadline); return ""; },
            listing: (_repo, timeout) => { assert.ok(timeout > 7 * 60_000); throw timedOut(); },
          }
        : { probe: (_repo, { deadline }) => { assertRemaining(deadline); throw timedOut(); } }),
    };
    const result = pickCommand(options(dir, "build"), seams);
    assertBusy(result, dir);
  });
}
