// review.mjs post reads prep's output from a file in the run's folder, not
// from its command line (archon-home #123), so a prep over 40,000 characters
// (Windows refuses a command line over 32,767 characters) still gets its
// review result.
import assert from "node:assert/strict";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { prepFile, review } from "./testing/review-cli.mjs";

const ON = ["--repository=o/r", "--pr=7"];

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
