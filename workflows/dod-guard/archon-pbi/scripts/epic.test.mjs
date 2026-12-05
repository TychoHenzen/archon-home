import assert from "node:assert/strict";
import { test } from "node:test";
import { EPIC_LABEL, epicGroup, readEpics } from "./epic.mjs";

const group = (kind, fields = {}) => ({ rootIssueNumber: 60, kind, reasons: [], openPullRequest: false, ...fields });

test("readEpics asks gh for the open issues with the epic label and returns their numbers", () => {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    return JSON.stringify([{ number: 60 }, { number: 61 }]);
  };

  assert.deepEqual(readEpics("o/r", run), [60, 61]);
  assert.deepEqual(calls[0].slice(0, 8), ["issue", "list", "--repo", "o/r", "--state", "open", "--label", EPIC_LABEL]);
});

test("an epic the classifier would build goes to refinement with a reason that says why", () => {
  for (const kind of ["eligible", "in-progress", "needs-refinement"]) {
    const sent = epicGroup(group(kind), [60]);

    assert.equal(sent.kind, "needs-refinement", kind);
    assert.match(sent.reasons.at(-1), /issue #60 is labelled Effort 13 - Epic/u, kind);
  }
});

test("a done or held epic, an epic under review and every other root keep their group", () => {
  const kept = [
    [group("complete"), [60]],
    [group("hold"), [60]],
    [group("in-progress", { openPullRequest: true }), [60]],
    [group("eligible"), [61]],
    [group("eligible"), []],
  ];

  for (const [found, epics] of kept) {
    assert.equal(epicGroup(found, epics), found);
  }
});
