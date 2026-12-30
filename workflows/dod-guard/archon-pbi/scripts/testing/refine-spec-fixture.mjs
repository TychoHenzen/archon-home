import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const valid = `<!-- archon:spec kind=chore -->

## Request

> Keep the queue reliable.

## Goal

Maintainers can refine issues and read failures.

## Acceptance criteria

- [ ] The workflow records the original failure.

## Out of scope

- Other queues.
`;

export const initialRequests = [
  { commentId: 7, reason: "clarify the scope" },
  { commentId: 8, reason: "later question" },
];

// Both ordinary and request-aware publication tests use the same on-disk input.
export function prepareArtifacts(t, requests) {
  const root = mkdtempSync(join(tmpdir(), "refine-spec-apply-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts");
  const dodGuard = join(root, "dod-guard");
  mkdirSync(artifacts);
  mkdirSync(join(dodGuard, "lib"), { recursive: true });
  writeFileSync(join(dodGuard, "lib", "github-text-check.mjs"), "process.exit(0);\n");
  writeFileSync(join(artifacts, "refined-spec.md"), valid);
  writeFileSync(join(artifacts, "refinement-input.json"), JSON.stringify({ refineRequests: requests }));
  return { artifacts, dodGuard };
}

const issueRunner = (state) => (args) => {
  state.calls.push(["gh", ...args]);
  if (args[1] === "edit") {
    state.body = valid;
    return "";
  }
  return JSON.stringify({ body: state.body });
};

const requestRunner = (state) => ({ action, comments }) => {
  state.calls.push(["request", action, comments]);
  if (action === "clear") {
    state.requests = state.requests.filter(({ commentId }) => !comments.includes(commentId));
  }
  return { ok: true, requests: [...state.requests] };
};

export function setup(t, { requests = initialRequests } = {}) {
  const { artifacts, dodGuard } = prepareArtifacts(t, requests);
  writeFileSync(
    join(artifacts, "addressed-refine-request.json"),
    JSON.stringify({ commentId: 7 }),
  );
  const state = { body: valid, requests: [...requests], calls: [] };
  return { artifacts, dodGuard, state, runGh: issueRunner(state), runRequestAction: requestRunner(state) };
}
