import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { prepFile, review } from "./testing/review-cli.mjs";
import { HEAD, judgeDir, readJson, stageOf } from "./testing/review-judge-fixture.mjs";

const POSTED = "https://github.com/o/r/pull/7#pullrequestreview-55";

// E1, through to the review on GitHub: with a judge's scratch file moved out of
// the checkout, the merge round and the build go on and the review posts once.
test("E1: the review posts once a judge's scratch file has left the checkout", (t) => {
  const { dir, repo } = judgeDir(t);
  writeFileSync(join(repo, "added_list.tmp"), "a.mjs\n");
  review(["judged", `--dir=${dir}`]);
  assert.notEqual(review(["merge-plan", `--dir=${dir}`]).state, "halt");
  review(["build", `--dir=${dir}`, "--merged=run"]);
  assert.equal(stageOf(dir, "build").state, "ready");
  const payload = readJson(join(dir, "payload.json"));
  const formal = { id: 55, html_url: POSTED, commit_id: HEAD, author_association: "OWNER", body: payload.body };
  const comments = payload.comments.map((comment, index) => ({ ...comment, id: index + 10,
    pull_request_review_id: 55, body: `${comment.body}\n\nGH-${index + 10}` }));
  const gh = fakeGh(dir, [
    ["--method POST repos/o/r/pulls/7/reviews", JSON.stringify(formal)],
    ["pulls/7/reviews", ["[[]]", JSON.stringify([[formal]])]],
    ["pulls/7/comments", JSON.stringify([comments])],
    ["pulls/7", JSON.stringify({ head: { sha: HEAD } })],
  ]);
  const prep = prepFile(dir, { state: "ready", dir, head: HEAD, summary: "" });
  const post = review(["post", `--prep=${prep}`, "--repository=o/r", "--pr=7"], gh.env);
  assert.equal(post.outcome, "advanced");
  assert.match(post.summary, new RegExp(POSTED, "u"));
  const writes = gh.calls().filter(({ args }) => args.includes("--method"));
  assert.equal(writes.length, 1, "the review is posted once");
  assert.equal(writes[0].args[3], "repos/o/r/pulls/7/reviews");
  assert.equal(JSON.parse(writes[0].files["--input"]).commit_id, HEAD);
  assert.equal(git(repo, ["status", "--porcelain", "--untracked-files=all"]), "");
});
