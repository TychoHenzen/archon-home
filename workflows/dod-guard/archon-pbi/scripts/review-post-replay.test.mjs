import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { prepFile, readyReview, review } from "./testing/review-cli.mjs";

const ON = ["--repository=o/r", "--pr=7"];
const HEAD = "0909090909090909090909090909090909090909";
const POSTED = "https://github.com/o/r/pull/7#pullrequestreview-55";

test("replaying a ready review reuses the first formal review after later pushes", (t) => {
  const dir = scratch(t);
  const old = "a".repeat(40);
  const first = {
    id: 55,
    html_url: POSTED,
    commit_id: old,
    author_association: "OWNER",
    body: `<!-- dod-guard:review-pr head=${old} recommendation=REQUEST_CHANGES -->`,
  };
  const prep = readyReview(dir, { head: HEAD, payload: { commit_id: HEAD, event: "COMMENT" } });
  const gh = fakeGh(dir, [
    ["pulls/7/reviews", JSON.stringify([[{ id: 12, body: "", commit_id: HEAD }], [first]])],
    ["pulls/7/comments", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: "b".repeat(40) } })],
  ]);
  const result = review(["post", `--prep=${prepFile(dir, prep)}`, ...ON], gh.env);
  assert.deepEqual([result.outcome, result.summary], ["advanced", `REQUEST_CHANGES ${POSTED}`]);
  assert.ok(gh.calls()[0].args.includes("--paginate"));
  assert.equal(gh.calls().filter(({ args }) => args.includes("--method")).length, 0);
});

test("sequential worker replay after an accepted POST never posts a second review", (t) => {
  const dir = scratch(t);
  const old = "a".repeat(40);
  const first = {
    id: 55,
    html_url: POSTED,
    commit_id: HEAD,
    author_association: "OWNER",
    body: `<!-- dod-guard:review-pr head=${HEAD} recommendation=REQUEST_CHANGES -->`,
  };
  const prep = readyReview(dir, { head: HEAD, payload: { commit_id: HEAD, event: "COMMENT" } });
  writeFileSync(join(prep.dir, "stage-build.json"), JSON.stringify({
    state: "ready",
    recommendation: "REQUEST_CHANGES",
  }));
  const repliesFile = join(dir, "fake-gh-replies.json");
  const gh = fakeGh(dir, [
    ["reviews?per_page=100", "[[]]"],
    ["--method POST repos/o/r/pulls/7/reviews", JSON.stringify(first)],
    ["pulls/7/comments", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: HEAD } })],
  ]);
  const prepPath = prepFile(dir, prep);

  const posted = review(["post", `--prep=${prepPath}`, ...ON], gh.env);
  assert.deepEqual([posted.outcome, posted.summary], ["advanced", `REQUEST_CHANGES ${POSTED}`]);

  writeFileSync(repliesFile, JSON.stringify([
    ["pulls/7/reviews", JSON.stringify([[], [first]])],
    ["pulls/7/comments", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: old } })],
  ]));
  const replayed = review(["post", `--prep=${prepPath}`, ...ON], gh.env);

  assert.deepEqual([replayed.outcome, replayed.summary], ["advanced", `REQUEST_CHANGES ${POSTED}`]);
  const posts = gh.calls().filter(({ args }) => args.includes("--method") && args.includes("POST"));
  assert.equal(posts.length, 1);
});

test("an unverifiable formal review record must not cause another post", (t) => {
  const dir = scratch(t);
  const suspicious = {
    id: 55,
    html_url: POSTED.replace("/pull/7#", "/pull/8#"),
    commit_id: HEAD,
    body: `<!-- dod-guard:review-pr head=${HEAD} recommendation=APPROVE -->`,
  };
  const prep = readyReview(dir, { head: HEAD, payload: { commit_id: HEAD, event: "COMMENT" } });
  const listings = [
    [[{ ...suspicious, author_association: "OWNER" }]],
    [[{ ...suspicious, html_url: POSTED, author_association: "NONE" }]],
    [[{
      ...suspicious,
      html_url: POSTED,
      author_association: "OWNER",
      body: "<!-- dod-guard:review-pr malformed -->",
    }]],
    { partial: [] },
  ];
  for (const value of listings) {
    const listing = JSON.stringify(value);
    const gh = fakeGh(dir, [["pulls/7/reviews", listing]]);
    const result = review(["post", `--prep=${prepFile(dir, prep)}`, ...ON], gh.env);
    assert.equal(result.outcome, "blocked");
    assert.equal(gh.calls().filter(({ args }) => args.includes("--method")).length, 0);
  }
});
