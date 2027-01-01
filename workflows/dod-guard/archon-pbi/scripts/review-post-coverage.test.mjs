import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { prepFile, readyReview, review } from "./testing/review-cli.mjs";

const HEAD = "a".repeat(40);
const URL = "https://github.com/o/r/pull/7#pullrequestreview-55";
const body = `<!-- dod-guard:review-pr head=${HEAD} recommendation=REQUEST_CHANGES -->\n` +
  "<!-- dod-guard:review-pr all-findings=2 -->\nFindings: 0 BLOCKER, 0 MAJOR, 2 MINOR. Threads to fix: 2.";
const formal = { id: 55, html_url: URL, commit_id: HEAD, author_association: "OWNER", body };
const marker = (id) => `<!-- dod-guard:review-pr finding=${id} head=${HEAD} -->`;
const whole = (id) => ({ commit_id: HEAD, path: "renamed.mjs", subject_type: "file",
  body: `**MINOR** finding\n${marker(id)}\n<!-- dod-guard:review-pr file-thread head=${HEAD} -->` });
const labelled = (id) => ({ id, path: "renamed.mjs", body: `${whole(id).body}\n\nGH-${id}` });
function execute(t, comments) {
  const dir = scratch(t, "pbi-review-coverage-");
  const prep = readyReview(dir, { head: HEAD, payload: { commit_id: HEAD, event: "COMMENT", body, comments: [] } });
  writeFileSync(join(prep.dir, "file-comments.json"), JSON.stringify([whole(1), whole(2)]));
  const gh = fakeGh(dir, [["pulls/7/reviews", JSON.stringify([[formal]])],
    ["--method POST repos/o/r/pulls/7/comments", "{}"], ["pulls/7/comments", JSON.stringify([comments])]]);
  const result = review(["post", `--prep=${prepFile(dir, prep)}`, "--repository=o/r", "--pr=7"], gh.env);
  return { result, writes: gh.calls().filter(({ args }) => args.includes("--method")) };
}

test("same-path original whole-file threads are tracked separately and replay posts no second review", (t) => {
  const { result, writes } = execute(t, [labelled(1), labelled(2)]);
  assert.equal(result.outcome, "advanced");
  assert.match(result.summary, /GH-1.*GH-2/u);
  assert.deepEqual(writes, []);
});

test("missing original whole-file finding tries only that original comment and blocks if readback incomplete", (t) => {
  const { result, writes } = execute(t, [labelled(1)]);
  assert.equal(result.outcome, "blocked");
  assert.match(result.blocked, /1 of 2 original finding threads/u);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].args[3], "repos/o/r/pulls/7/comments");
  assert.match(JSON.parse(writes[0].files["--input"]).body, /finding=2 /u);
});
