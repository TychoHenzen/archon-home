import assert from "node:assert/strict";
import { test } from "node:test";
import { parksOn } from "./issues.mjs";
import { PARK } from "./testing/fakes.mjs";

test("parksOn reads trusted parks and every later comment by someone with write access", () => {
  const comments = [
    { id: 1, author_association: "OWNER", created_at: "2026-11-20T00:00:00Z", body: PARK("needs an answer", "the owner answers Q1") },
    { id: 2, author_association: "NONE", created_at: "2026-11-21T00:00:00Z", body: PARK("stranger", "never") },
    { id: 3, author_association: "OWNER", created_at: "2026-11-21T00:00:00Z", body: "Q1: A" },
    { id: 4, author_association: "OWNER", created_at: "2026-11-22T00:00:00Z", body: "## Refinement\n\n<!-- dod-guard-refinement -->" },
    { id: 5, author_association: "NONE", created_at: "2026-11-22T00:00:00Z", body: "drive-by" },
  ];
  const [park, ...rest] = parksOn(comments, { repository: "o/r", issue: 9, title: "t" });
  assert.equal(rest.length, 0);
  assert.equal(park.comment, 1);
  assert.equal(park.blocked, "needs an answer");
  assert.deepEqual(
    park.after.map(({ id, record }) => [id, record]),
    [
      [3, false],
      [4, true],
    ],
  );
});

