import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { apply } from "./refine-spec.mjs";

const valid = `<!-- archon:spec kind=chore -->

## Request

> Keep the queue reliable.

## Goal

Maintainers can refine issues and read failures.

## Acceptance criteria

- [ ] The workflow records the original failure.

## Out of scope

- Other queues.
`;

const initialRequests = [
  { commentId: 7, reason: "clarify the scope" },
  { commentId: 8, reason: "later question" },
];

function setup(t, { requests = initialRequests } = {}) {
  const root = mkdtempSync(join(tmpdir(), "refine-spec-apply-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts");
  const dodGuard = join(root, "dod-guard");
  mkdirSync(artifacts);
  mkdirSync(join(dodGuard, "lib"), { recursive: true });
  writeFileSync(join(dodGuard, "lib", "github-text-check.mjs"), "process.exit(0);\n");
  writeFileSync(join(artifacts, "refined-spec.md"), valid);
  writeFileSync(join(artifacts, "refinement-input.json"), JSON.stringify({ refineRequests: requests }));
  writeFileSync(
    join(artifacts, "addressed-refine-request.json"),
    JSON.stringify({ commentId: 7 }),
  );

  const state = { body: valid, requests: [...requests], calls: [] };
  const runGh = (args) => {
    state.calls.push(["gh", ...args]);
    if (args[1] === "edit") {
      state.body = valid;
      return "";
    }
    return JSON.stringify({ body: state.body });
  };
  const runRequestAction = ({ action, comments }) => {
    state.calls.push(["request", action, comments]);
    if (action === "clear") {
      state.requests = state.requests.filter(({ commentId }) => !comments.includes(commentId));
    }
    return { ok: true, requests: [...state.requests] };
  };
  return { artifacts, dodGuard, state, runGh, runRequestAction };
}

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
  const ordinaryRefinementCheckPasses = state.requests.length === 0;
  assert.equal(ordinaryRefinementCheckPasses, true);
  assert.match(JSON.parse(output).summary, /refine request 7 is clear/u);
});

test("apply validates the written spec, edits the selected issue and reads its body back", (t) => {
  const root = mkdtempSync(join(tmpdir(), "refine-spec-apply-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts");
  const dodGuard = join(root, "dod-guard");
  mkdirSync(artifacts);
  mkdirSync(join(dodGuard, "lib"), { recursive: true });
  writeFileSync(join(dodGuard, "lib", "github-text-check.mjs"), "process.exit(0);\n");
  writeFileSync(join(artifacts, "refined-spec.md"), valid);
  writeFileSync(join(artifacts, "refinement-input.json"), JSON.stringify({ refineRequests: [] }));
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

test("E3: publication failure or mismatched readback leaves the handled request active", async (t) => {
  for (const failure of ["publication", "readback"]) {
    await t.test(failure, (subtest) => {
      const { artifacts, dodGuard, state, runRequestAction } = setup(subtest, {
        requests: [initialRequests[0]],
      });
      const runGh = (args) => {
        if (args[1] === "edit" && failure === "publication") throw new Error("publication failed");
        if (args[1] === "view") return JSON.stringify({ body: "different body" });
        return "";
      };

      assert.throws(
        () => apply(
          { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
          runGh,
          runRequestAction,
        ),
        failure === "publication" ? /publication failed/u : /did not read back/u,
      );
      assert.deepEqual(state.requests, [initialRequests[0]]);
      assert.equal(state.calls.some(([kind, action]) => kind === "request" && action === "clear"), false);
    });
  }
});

test("E4: retry after a clear failure that already took effect stays safe", (t) => {
  const { artifacts, dodGuard, state, runGh } = setup(t);
  let clearAttempts = 0;
  const runRequestAction = ({ action, comments }) => {
    state.calls.push(["request", action, comments]);
    if (action === "clear" && ++clearAttempts === 1) {
      state.requests = state.requests.filter(({ commentId }) => !comments.includes(commentId));
      throw new Error("clear did not complete");
    }
    if (action === "clear") {
      state.requests = state.requests.filter(({ commentId }) => !comments.includes(commentId));
    }
    return { ok: true, requests: [...state.requests] };
  };
  const args = { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard };

  assert.throws(() => apply(args, runGh, runRequestAction), /clear did not complete/u);
  assert.deepEqual(state.requests, [initialRequests[1]]);
  apply(args, runGh, runRequestAction);

  assert.deepEqual(state.requests, [initialRequests[1]]);
  assert.equal(clearAttempts, 1);
});

test("apply verifies that the addressed request matches prepared and live comments", (t) => {
  const { artifacts, dodGuard, state, runGh, runRequestAction } = setup(t, {
    requests: [initialRequests[0]],
  });
  const changedRequest = ({ action, comments }) => {
    state.calls.push(["request", action, comments]);
    return { ok: true, requests: [{ commentId: 7, reason: "a different request" }] };
  };

  assert.throws(
    () => apply(
      { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
      runGh,
      changedRequest,
    ),
    /no longer matches the prepared request/u,
  );
  assert.equal(state.calls.some(([kind]) => kind === "gh"), false);
});
