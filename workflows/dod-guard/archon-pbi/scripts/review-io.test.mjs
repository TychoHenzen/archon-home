import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { scanArgs } from "./review.mjs";
import { reviewGh } from "./review-io.mjs";

// Exit 3 is review-findings.mjs refusing its flags; with flags it accepts, an
// empty plugin list fails later, at the quality-guard lookup.
test("prep's scan hands review-pr the merge base in flags its scan accepts", (t) => {
  const dir = scratch(t);
  const registry = join(dir, "plugins.json");
  writeFileSync(registry, "[]");
  const base = "b".repeat(40);
  const args = scanArgs({ registry, repo: dir, dir, base });
  assert.ok(args.includes("--client=codex"));
  assert.ok(args.includes(`--base=${base}`), args.join(" "));
  const findings = dodGuardPath("skills/review-pr/scripts/review-findings.mjs");
  const scan = spawnSync(process.execPath, [findings, ...args], { encoding: "utf8" });
  assert.notEqual(scan.status, 3, scan.stderr);
  assert.match(scan.stderr, /quality-guard/u);
});

test("the review's gh asks a read again after a 502, and posts the review once only", () => {
  const busy = { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)\n" };
  const scripted = (...replies) => {
    const calls = [];
    const spawn = (command, args) => {
      calls.push(args);
      return replies[calls.length - 1];
    };
    return { calls, gh: reviewGh({ spawn, pauses: [2000, 8000], pause: () => {} }) };
  };
  const read = scripted(busy, { status: 0, stdout: '{"head":{"sha":"abc"}}', stderr: "" });
  assert.equal(read.gh(["api", "repos/o/r/pulls/7"]), '{"head":{"sha":"abc"}}');
  assert.equal(read.calls.length, 2);

  const post = scripted(busy, { status: 0, stdout: "{}", stderr: "" });
  const args = ["api", "--method", "POST", "repos/o/r/pulls/7/reviews", "--input", "payload.json"];
  assert.throws(() => post.gh(args), /^Error: gh: Server Error \(HTTP 502\)$/u);
  assert.equal(post.calls.length, 1);
});
