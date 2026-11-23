import assert from "node:assert/strict";
import { test } from "node:test";
import { limitStop, waitReason } from "./limit.mjs";

const UNTIL = "2026-11-23T19:10:00.000Z";

const failed = (step, providerFailure) =>
  JSON.stringify({
    type: "node_error",
    step,
    execution: { lifecycle: { status: "failed", error: `Node '${step}' failed`, providerFailure } },
  });
const quota = (step) => failed(step, { class: "quota_exhausted", resetAt: UNTIL, evidence: "out of usage credits" });
const marker = (type) => JSON.stringify({ type, workflow_name: "pbi-build-queue" });
const logOf = (...lines) => `${lines.join("\n")}\n`;

test("limitStop names the first node the provider's usage limit stopped, and when it resets", () => {
  const log = logOf(marker("workflow_start"), quota("task__task-small"), quota("root__tasks"));
  assert.deepEqual(limitStop(log), { node: "task__task-small", until: UNTIL });
});

test("limitStop counts a rate limit as a limit, and no other provider failure", () => {
  const rate = failed("root__assess", { class: "rate_limited", evidence: "slow down" });
  assert.deepEqual(limitStop(logOf(marker("workflow_start"), rate)), { node: "root__assess", until: "" });
  const auth = failed("root__assess", { class: "auth", evidence: "bad token" });
  assert.equal(limitStop(logOf(marker("workflow_start"), auth, failed("root__fix", undefined))), null);
});

test("limitStop ignores a limit the run already waited out, so a later failure still parks", () => {
  const log = logOf(marker("workflow_start"), quota("task__task-small"), marker("workflow_resume"), failed("root__fix"));
  assert.equal(limitStop(log), null);
  const again = logOf(marker("workflow_start"), quota("task__task-small"), marker("workflow_resume"), quota("root__fix"));
  assert.deepEqual(limitStop(again), { node: "root__fix", until: UNTIL });
});

test("limitStop skips a line that is not JSON", () => {
  assert.deepEqual(limitStop(`not json\n${quota("root__start")}\n{"type":`), { node: "root__start", until: UNTIL });
});

test("waitReason says the root stays unparked until Archon resumes the run", () => {
  assert.equal(
    waitReason({ node: "task__task-small", until: UNTIL }),
    `task__task-small hit the provider's usage or rate limit, which resets at ${UNTIL}; Archon resumes this run then, so the root stays unparked`,
  );
  assert.equal(
    waitReason({ node: "root__assess", until: "" }),
    "root__assess hit the provider's usage or rate limit; Archon resumes this run once it resets, so the root stays unparked",
  );
});
