import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareCommand } from "./refine-spec.mjs";

test("prepare exposes tracked checkout and pinned guidance reads with run artifact writes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "refine-spec-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, "checkout");
  const artifacts = join(root, "artifacts");
  const dodGuard = join(root, "dod-guard");
  mkdirSync(checkout);
  mkdirSync(artifacts);
  mkdirSync(dodGuard);
  writeFileSync(join(checkout, "tracked.md"), "read only\n");
  writeFileSync(join(dodGuard, "SKILL.md"), "pinned refinement guidance\n");
  execFileSync("git", ["init", "-q", checkout]);
  execFileSync("git", ["add", "tracked.md"], { cwd: checkout });

  const requestCalls = [];
  const path = prepareCommand(
    { repository: "owner/repo", issue: "12", dir: artifacts, repo: checkout, "dod-guard": dodGuard },
    () => JSON.stringify({ body: "source", comments: [], labels: [] }),
    (request) => {
      requestCalls.push(request);
      return { ok: true, requests: [{ commentId: 7, reason: "clarify the scope" }] };
    },
  );
  const input = JSON.parse(readFileSync(path, "utf8"));
  const manifest = JSON.parse(readFileSync(join(artifacts, "refine-files.json"), "utf8"));

  assert.equal(input.body, "source");
  assert.equal(input.requestQuote, null);
  assert.deepEqual(input.refineRequests, [{ commentId: 7, reason: "clarify the scope" }]);
  assert.deepEqual(requestCalls, [{
    dodGuard,
    repository: "owner/repo",
    issue: "12",
    action: "list",
  }]);
  assert.deepEqual(manifest.read.checkout.tracked, ["tracked.md"]);
  assert.equal(manifest.read.dod_guard, dodGuard);
  assert.equal(manifest.read.other_issues, join(artifacts, "refinement-others.json"));
  assert.equal(manifest.read.source, path);
  assert.equal(manifest.write.spec, join(artifacts, "refined-spec.md"));
  assert.equal(manifest.write.addressed_request, join(artifacts, "addressed-refine-request.json"));
});
