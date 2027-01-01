import assert from "node:assert/strict";
import { test } from "node:test";
import { itemState, parkedIn, parksOn } from "./issues.mjs";
import { commentsRoute, fakeRun, ok, PARK } from "./testing/fakes.mjs";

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

test("a park search at its 100-issue ceiling marks coverage incomplete", () => {
  const found = Array.from({ length: 100 }, (_, index) => ({ number: index + 1, title: "t" }));
  const run = (_command, args) => ({
    status: 0,
    stdout: JSON.stringify(args[0] === "search" ? found : []),
    stderr: "",
  });

  assert.deepEqual(parkedIn(run, "o/r", { runs: [] }), { parks: [], complete: false });
});

test("park references resolve qualified issues and pull links by repository while keeping local shorthand", () => {
  const park = {
    id: 1,
    author_association: "OWNER",
    created_at: "2026-11-20T00:00:00Z",
    body: PARK(
      "waits for coleam00/Archon#8690, TychoHenzen/archon-home#8690 and https://github.com/acme/tools/pull/42",
      "the PR #8690 closes",
    ),
  };
  const run = fakeRun([
    ["gh search issues", ok([{ number: 9, title: "park" }])],
    commentsRoute([park]),
    ["gh api repos/coleam00/Archon/issues/8690", ok({ state: "closed", title: "upstream issue" })],
    ["gh api repos/TychoHenzen/archon-home/issues/8690", ok({ state: "open", title: "local issue" })],
    ["gh api repos/acme/tools/issues/42", ok({ state: "closed", title: "upstream pull", pull_request: {} })],
    ["gh api repos/o/r/issues/8690", ok({ state: "open", title: "local pull", pull_request: {} })],
  ]);

  const result = parkedIn(run.fn, "o/r", { runs: [] });

  assert.deepEqual(
    result.parks[0].references.map(({ repository, number, kind, state }) => [repository, number, kind, state]),
    [
      ["coleam00/Archon", 8690, "issue", "closed"],
      ["TychoHenzen/archon-home", 8690, "issue", "open"],
      ["acme/tools", 42, "pull request", "closed"],
      ["o/r", 8690, "pull request", "open"],
    ],
  );
  assert.equal(result.parks[0].referencesComplete, true);
});

test("an unreadable or malformed GitHub item remains unknown with its repository", () => {
  const failed = itemState(() => ({ status: 1, stdout: "", stderr: "not found" }), "coleam00/Archon", 8690);
  const malformed = itemState(() => ok("not json"), "o/r", 8690);

  assert.deepEqual(failed, { repository: "coleam00/Archon", number: 8690, state: "unknown" });
  assert.deepEqual(malformed, { repository: "o/r", number: 8690, state: "unknown" });
});
