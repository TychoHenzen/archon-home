import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { packwizPath } from "./pack-candidate-tools.mjs";

import { check, fixture } from "./testing/pack-candidate.mjs";

test("refresh then scan the same committed tree, not dirty caller bytes", (t) => {
  const run = fixture(t);
  writeFileSync(join(run.repo, "index.toml"), "not committed\n");
  const checked = check(run);
  const { head, base } = checked.call();
  assert.deepEqual({ head, base }, { head: run.head, base: run.base });
  assert.deepEqual(checked.seen, ["refresh", "quality"]);
  assert.equal(readFileSync(join(run.repo, "index.toml"), "utf8"), "not committed\n");
});
test("stale pack hashes stop before quality and never rewrite the candidate", (t) => {
  const run = fixture(t);
  const checked = check(run, { refresh: tree => writeFileSync(join(tree, "index.toml"), "new hash\n") });
  assert.throws(checked.call, /Packwiz refresh changes the committed tree:[\s\S]*index\.toml/u);
  assert.deepEqual(checked.seen, ["refresh"]);
  assert.equal(git(run.repo, ["status", "--porcelain"]), "");
});

test("the pinned quality failure refuses the same read-only replay without touching caller files", (t) => {
  const run = fixture(t);
  writeFileSync(join(run.repo, "index.toml"), "caller bytes\n");
  const checked = check(run, { quality: () => { throw new Error("pinned quality finding"); } });
  assert.throws(checked.call, /pinned quality finding/u);
  assert.deepEqual(checked.seen, ["refresh", "quality"]);
  assert.equal(readFileSync(join(run.repo, "index.toml"), "utf8"), "caller bytes\n");
  assert.equal(git(run.repo, ["status", "--porcelain"]), "M index.toml");
});

test("a missing exact scanner pin explains the problem and runs no tools", (t) => {
  const run = fixture(t);
  run.env.ARCHON_QUALITY_GUARD_REPO = join(run.repo, "missing");
  const checked = check(run);
  assert.throws(checked.call, /Missing exact quality-guard commit/u);
  assert.deepEqual(checked.seen, []);
});

test("a candidate without the new base and a base racing validation are refused", (t) => {
  const run = fixture(t);
  assert.throws(check(run, {}, () => "a".repeat(40)).call, /does not contain current protected base/u);
  let queries = 0;
  assert.throws(check(run, {}, () => ++queries === 1 ? run.base : run.head).call, /base moved/u);
});

test("the quality tool cannot alter the bytes checked by Packwiz", (t) => {
  const run = fixture(t);
  const checked = check(run, { quality: tree => writeFileSync(join(tree, "index.toml"), "changed\n") });
  assert.throws(checked.call, /changes the committed tree/u);
  assert.deepEqual(checked.seen, ["refresh", "quality"]);
});

test("missing Packwiz is reported without a version fallback", () => {
  assert.throws(() => packwizPath({ PATH: "" }), /Missing Packwiz on PATH.*CI/u);
});
