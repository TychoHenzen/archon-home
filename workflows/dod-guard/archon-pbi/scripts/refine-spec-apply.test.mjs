import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { apply } from "./refine-spec.mjs";
import { valid, initialRequests, prepareArtifacts, setup } from "./testing/refine-spec-fixture.mjs";

test("E1: clearing the handled request lets the ordinary refinement check pass", (t) => {
  const { artifacts, dodGuard, state, runGh, runRequestAction } = setup(t, {
    requests: [initialRequests[0]],
  });
  const output = apply(
    { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
    runGh,
    runRequestAction,
  );

  assert.deepEqual(state.calls, [
    ["request", "list", undefined],
    ["gh", "issue", "edit", "12", "--repo", "owner/repo", "--body-file", join(artifacts, "refined-spec.md")],
    ["gh", "issue", "view", "12", "--repo", "owner/repo", "--json", "body"],
    ["request", "clear", [7]],
  ]);
  assert.deepEqual(state.requests, []);
  assert.match(JSON.parse(output).summary, /refine request 7 is clear/u);
});

test("apply validates the written spec, edits the selected issue and reads its body back", (t) => {
  const { artifacts, dodGuard } = prepareArtifacts(t, []);
  const calls = [];
  const output = apply({ repository: "owner/repo", issue: "12", dir: artifacts, dodGuard }, (args) => {
    calls.push(args);
    return args[1] === "edit" ? "" : JSON.stringify({ body: valid });
  });

  assert.deepEqual(calls, [
    ["issue", "edit", "12", "--repo", "owner/repo", "--body-file", join(artifacts, "refined-spec.md")],
    ["issue", "view", "12", "--repo", "owner/repo", "--json", "body"],
  ]);
  assert.deepEqual(JSON.parse(output), {
    outcome: "advanced",
    blocked: "",
    unblocks_when: "",
    question: "",
    summary: "Issue #12 has a validated refined spec, applied and read back.",
  });
});

test("E2: publishing one request leaves later and unanswered requests active", (t) => {
  const { artifacts, dodGuard, state, runGh, runRequestAction } = setup(t);
  apply(
    { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
    runGh,
    runRequestAction,
  );

  assert.deepEqual(state.requests, [initialRequests[1]]);
});
