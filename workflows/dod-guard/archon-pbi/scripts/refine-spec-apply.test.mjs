import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("apply validates the written spec, edits the selected issue and reads its body back", (t) => {
  const root = mkdtempSync(join(tmpdir(), "refine-spec-apply-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts");
  const dodGuard = join(root, "dod-guard");
  mkdirSync(artifacts);
  mkdirSync(join(dodGuard, "lib"), { recursive: true });
  writeFileSync(join(dodGuard, "lib", "github-text-check.mjs"), "process.exit(0);\n");
  writeFileSync(join(artifacts, "refined-spec.md"), valid);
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
