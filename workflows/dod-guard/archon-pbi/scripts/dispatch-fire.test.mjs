import assert from "node:assert/strict";
import { test } from "node:test";
import { fireBinding, fireDecisions, readReceipt } from "./dispatch-fire.mjs";

const receipt = (more = {}, bindingMore = {}) =>
  JSON.stringify({
    id: "r1",
    outcome: "matched",
    reason: null,
    bindings: [
      {
        bindingId: "b",
        status: "complete",
        error: null,
        forgeRefusal: null,
        requestStatus: "admitted",
        disposition: { status: "admitted", runId: "run-1" },
        ...bindingMore,
      },
    ],
    ...more,
  });

test("a receipt that admitted a request gives its run", () => {
  assert.deepEqual(readReceipt(receipt()), { status: "admitted", run: "run-1", reason: "" });
});

test("a request that queues or that overlap skips is not a refusal", () => {
  assert.equal(readReceipt(receipt({}, { requestStatus: "queued" })).status, "queued");
  const skipped = readReceipt(receipt({}, { requestStatus: "skipped", disposition: { status: "skipped" } }));
  assert.deepEqual(skipped, { status: "skipped", run: null, reason: "" });
});

test("the note Archon prints before the receipt does not hide it", () => {
  assert.equal(readReceipt(`Run run-1 is admitted; its checkout is prepared.\n${receipt()}`).status, "admitted");
});

test("a receipt that carries a refusal, or none at all, is refused with the reason", () => {
  const capacity = readReceipt(receipt({}, { error: "resource_capacity_conflict" }));
  assert.deepEqual(capacity, { status: "refused", run: null, reason: "resource_capacity_conflict" });
  assert.match(readReceipt(receipt({}, { forgeRefusal: { code: "no" } })).reason, /"code":"no"/u);
  assert.match(readReceipt(receipt({}, { status: "preparing" })).reason, /status is preparing/u);
  assert.match(readReceipt(receipt({}, { requestStatus: "denied" })).reason, /request's status is denied/u);
  const unmatched = readReceipt(receipt({ outcome: "unmatched", reason: "no binding" }));
  assert.match(unmatched.reason, /unmatched: no binding/u);
  assert.match(readReceipt(receipt({ bindings: [] })).reason, /outcome is matched$/u);
  assert.match(readReceipt("Archon says nothing useful").reason, /no receipt/u);
  assert.match(readReceipt("{ broken").reason, /no receipt/u);
  assert.match(readReceipt(undefined).reason, /no receipt/u);
});

function runner(result) {
  const calls = [];
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    return typeof result === "function" ? result(calls.length) : result;
  };
  return { run, calls };
}

test("fireBinding fires the binding file from the checkout, with no item", () => {
  const { run, calls } = runner({ status: 0, stdout: receipt(), stderr: "" });
  const fired = fireBinding({ file: "C:/t/b.json", cwd: "C:/repo" }, { run });
  assert.equal(fired.status, "admitted");
  assert.equal(calls[0].file, "archon");
  assert.deepEqual(calls[0].args, ["trigger", "fire", "--binding", "C:/t/b.json", "--no-item"]);
  assert.equal(calls[0].options.cwd, "C:/repo");
  assert.ok(calls[0].options.timeout > 0);
});

test("fireBinding refuses a fire that exits non-zero or cannot start, naming the first line of why", () => {
  const failed = fireBinding({ file: "b", cwd: "c" }, runner({ status: 1, stdout: "", stderr: "no server\nmore" }));
  assert.deepEqual(failed, { status: "refused", run: null, reason: "archon trigger fire failed: no server" });
  const gone = runner({ status: null, error: new Error("spawn archon ENOENT") });
  const missing = fireBinding({ file: "b", cwd: "c" }, gone);
  assert.match(missing.reason, /spawn archon ENOENT/u);
});

test("fireDecisions fires only the stages that say fire, in order, and a refusal does not stop the rest", () => {
  const decisions = [
    { stage: "merge", id: "m", file: "m.json", action: "fire" },
    { stage: "build", id: "b", file: "b.json", action: "skip" },
    { stage: "refine", id: "r", file: "r.json", action: "fire" },
    { stage: "metrics", id: "x", file: "x.json", action: "wait" },
  ];
  const { run, calls } = runner((n) =>
    n === 1 ? { status: 1, stdout: "", stderr: "refused" } : { status: 0, stdout: receipt(), stderr: "" },
  );
  const fired = fireDecisions(decisions, { cwd: "C:/repo", run });
  assert.deepEqual(fired.map(({ stage, status }) => [stage, status]), [["merge", "refused"], ["refine", "admitted"]]);
  assert.deepEqual(calls.map(({ args }) => args[3]), ["m.json", "r.json"]);
});
