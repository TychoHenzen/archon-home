// review.mjs post reads prep's output from a file in the run's folder, not
// from its command line (archon-home #123), so a prep over 40,000 characters
// (Windows refuses a command line over 32,767 characters) still gets its
// review result.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { fakeGh } from "./testing/fake-gh.mjs";
import { over40k } from "./testing/long-output.mjs";
import { prepFile, readyReview, review } from "./testing/review-cli.mjs";

const ON = ["--repository=o/r", "--pr=7"];
const HEAD = "0909090909090909090909090909090909090909";
const POSTED = "https://github.com/o/r/pull/7#pullrequestreview-55";

test("post blocks rather than fails when prep never ran", (t) => {
  const post = review(["post", `--prep=${prepFile(scratch(t), "")}`, ...ON]);
  assert.deepEqual(
    [post.outcome, post.blocked],
    ["blocked", "review-pr's prep never ran"],
  );
});

test("post reports an existing review as advanced without GitHub", (t) => {
  const summary = "review u is already posted at abc: APPROVE";
  const prep = { state: "exists", dir: "", head: "", summary };
  const post = review(["post", `--prep=${prepFile(scratch(t), prep)}`, ...ON]);
  assert.deepEqual([post.outcome, post.summary], ["advanced", summary]);
});

// E2
test("post answers from a 40,000-character prep in a file", (t) => {
  const sentence = "review u is already posted at abc: APPROVE, with all. ";
  const summary = sentence.repeat(800).trim();
  const prep = { state: "exists", dir: "", head: "", summary };
  const file = prepFile(scratch(t), prep);
  assert.ok(summary.length > 40_000);
  const post = review(["post", `--prep=${file}`, ...ON]);
  assert.deepEqual([post.outcome, post.summary], ["advanced", summary]);
  const stop = prepFile(scratch(t), { state: "blocked", blocked: summary });
  const stopped = review(["post", `--prep=${stop}`, ...ON]);
  assert.deepEqual(
    [stopped.outcome, stopped.summary],
    ["blocked", "review-pr stopped at prep"],
  );
});

// E2, through to the review on GitHub
test("post posts a review whose prep and body pass 40,000 characters", (t) => {
  const dir = scratch(t);
  const body = over40k("The change keeps every path it touches covered. ");
  const payload = { commit_id: HEAD, event: "COMMENT", body, comments: [] };
  const summary = over40k("The prep read every file of the change. ");
  const prep = readyReview(dir, { head: HEAD, payload, summary });
  const file = prepFile(dir, prep);
  const gh = fakeGh(dir, [
    ["--method POST repos/o/r/pulls/7/reviews", JSON.stringify({ id: 55, html_url: POSTED })],
    ["pulls/7/reviews", "[[]]"],
    ["pulls/7/comments", "[[]]"],
    ["pulls/7", JSON.stringify({ head: { sha: HEAD } })],
  ]);
  assert.ok(readFileSync(file, "utf8").length > 40_000);
  const post = review(["post", `--prep=${file}`, ...ON], gh.env);
  assert.deepEqual(
    [post.outcome, post.summary],
    ["advanced", `COMMENT ${POSTED}`],
  );
  const writes = gh.calls().filter(({ args }) => args.includes("--method"));
  assert.equal(writes.length, 1, "the review is posted once");
  const [sent] = writes;
  assert.deepEqual(sent.args.slice(0, 4), [
    "api",
    "--method",
    "POST",
    "repos/o/r/pulls/7/reviews",
  ]);
  assert.deepEqual(JSON.parse(sent.files["--input"]), payload);
  assert.ok(JSON.parse(sent.files["--input"]).body.length > 40_000);
});
