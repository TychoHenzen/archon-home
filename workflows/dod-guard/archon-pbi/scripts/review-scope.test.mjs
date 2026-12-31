import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { reviewScope, saveMerge } from "./review.mjs";
import { review } from "./testing/review-cli.mjs";

test("review file scopes replace planner evidence with only merge evidence", (t) => {
  const dir = realpathSync(scratch(t));
  const manifest = join(dir, "review-files.json");
  const options = { dir, artifacts: dir, pack: dir, plugin: dir };
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ root: dir, diff: "not-an-authority" }));
  writeFileSync(join(dir, "unified0.diff"), "evidence");
  writeFileSync(join(dir, "AGENTS.md"), "instructions");
  review(["scope", "--phase=plan", ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)]);
  let scopes = JSON.parse(readFileSync(manifest, "utf8"));
  assert.equal(scopes.diff, join(dir, "unified0.diff"));
  assert.equal(scopes.agents, join(dir, "AGENTS.md"));
  assert.equal(scopes.facts, undefined);
  const stale = join(dir, "merge.json");
  writeFileSync(stale, "{}");
  reviewScope({ ...options, phase: "merge" });
  assert.equal(existsSync(stale), false);
  scopes = JSON.parse(readFileSync(manifest, "utf8"));
  assert.deepEqual(Object.keys(scopes).sort(), ["candidates", "plan", "role", "skill", "stage_rules"]);
});

test("a merge reply writes only merge.json, without replacing an earlier save", (t) => {
  const dir = scratch(t);
  const file = join(dir, "merge.json");
  saveMerge({ dir }, { outcome: "blocked", payload: "anything" });
  assert.equal(existsSync(file), false);
  const payload = JSON.stringify({ groups: [], scanner: [] });
  saveMerge({ dir }, { outcome: "written", payload });
  assert.equal(readFileSync(file, "utf8"), payload);
  assert.throws(() => saveMerge({ dir }, { outcome: "written", payload }), /EEXIST/u);
});
