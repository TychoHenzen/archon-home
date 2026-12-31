import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, git, initRepo, scratch } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { review } from "./testing/review-cli.mjs";

test("restarting prep at the same head and base retains first-pass evidence", (t) => {
  const root = scratch(t);
  const repo = initRepo(t);
  writeFileSync(join(repo, "a.txt"), "a");
  commitAll(repo, "first");
  const head = git(repo, ["rev-parse", "HEAD"]);
  const ref = git(repo, ["branch", "--show-current"]);
  git(repo, ["remote", "add", "origin", "."]);
  const dir = join(root, `review-pr-7-${head.slice(0, 12)}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready", summary: "prior prep" }));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ pullRequest: 7, head, base: head, root: repo }));
  const artifacts = new Map([
    ["stage-plan.json", "durable plan"],
    ["unified0.diff", "durable diff"],
    ["scan.json", "durable scan"],
    ["pbi.json", "durable issue"],
    ["sub-issues.json", "durable child issues"],
    ["git-facts.txt", "durable Git facts"],
  ]);
  for (const [name, contents] of artifacts) {
    writeFileSync(join(dir, name), contents);
  }
  const gh = fakeGh(root, [
    ["pulls/7/reviews", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: head }, base: { ref } })],
  ]);
  const result = review([
    "prep",
    "--repository=o/r",
    "--pr=7",
    "--issue=9",
    `--repo=${repo}`,
    `--root=${root}`,
  ], gh.env);
  assert.equal(result.state, "ready", result.blocked);
  assert.equal(result.summary, "prior prep");
  for (const [name, contents] of artifacts) {
    assert.equal(readFileSync(join(dir, name), "utf8"), contents, name);
  }
});
