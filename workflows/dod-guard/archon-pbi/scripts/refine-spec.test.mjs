import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateSpec } from "./refine-spec.mjs";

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

test("refinement validation accepts a chore spec with an acceptance checkbox", () => {
  assert.equal(validateSpec(valid), valid);
});

test("refinement validation rejects an unrefined body and implementation handoffs", () => {
  assert.throws(() => validateSpec("ordinary issue text"), /supported archon:spec marker/u);
  assert.throws(
    () => validateSpec(`${valid}\n## Implementation handoff\n\nDo this next.\n`),
    /must not contain implementation handoff or plan sections/u,
  );
});

test("prepared refinement files expose tracked checkout and pinned guidance reads with run artifact writes", async () => {
  const { prepareCommand } = await import("./refine-spec.mjs");
  const root = mkdtempSync(join(tmpdir(), "refine-spec-"));
  try {
    const checkout = join(root, "checkout");
    const artifacts = join(root, "artifacts");
    const dodGuard = join(root, "dod-guard");
    mkdirSync(checkout);
    mkdirSync(artifacts);
    mkdirSync(dodGuard);
    writeFileSync(join(checkout, "tracked.md"), "read only\n");
    writeFileSync(join(dodGuard, "SKILL.md"), "pinned refinement guidance\n");
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-q", checkout]);
    execFileSync("git", ["add", "tracked.md"], { cwd: checkout });
    const path = prepareCommand(
      { repository: "owner/repo", issue: "12", dir: artifacts, repo: checkout, "dod-guard": dodGuard },
      () => JSON.stringify({ body: "source", comments: [], labels: [] }),
    );
    const input = JSON.parse(readFileSync(path, "utf8"));
    const manifest = JSON.parse(readFileSync(join(artifacts, "refine-files.json"), "utf8"));
    assert.equal(input.body, "source");
    assert.deepEqual(manifest.read.checkout.tracked, ["tracked.md"]);
    assert.equal(manifest.read.dod_guard, dodGuard);
    assert.equal(manifest.read.other_issues, join(artifacts, "refinement-others.json"));
    assert.equal(manifest.read.source, path);
    assert.equal(manifest.write.spec, join(artifacts, "refined-spec.md"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("apply validates the written spec, edits the selected issue and reads its body back", async () => {
  const { apply } = await import("./refine-spec.mjs");
  const root = mkdtempSync(join(tmpdir(), "refine-spec-apply-"));
  try {
    const artifacts = join(root, "artifacts");
    const dodGuard = join(root, "dod-guard");
    mkdirSync(artifacts);
    mkdirSync(join(dodGuard, "lib"), { recursive: true });
    writeFileSync(join(dodGuard, "lib", "github-text-check.mjs"), "process.exit(0);\n");
    writeFileSync(join(artifacts, "refined-spec.md"), valid);
    const calls = [];
    const output = apply(
      { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard },
      (args) => {
        calls.push(args);
        if (args[1] === "edit") return "";
        return JSON.stringify({ body: valid });
      },
    );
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
