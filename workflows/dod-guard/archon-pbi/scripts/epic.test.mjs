import assert from "node:assert/strict";
import { test } from "node:test";
import { EPIC_LABEL, epicGh, epicGroup, readEpics } from "./epic.mjs";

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

const splitComment = { id: 1, author_association: "OWNER", body: "## Split into separate issues\n\n<!-- pbi-split -->\n\n- #119\n- #120\n" };
const superseded = (...numbers) => group("hold", { reasons: numbers.map((number) => `issue #60 is superseded by #${number}`) });
const states = (entries) => new Map(entries);

test("a split root whose replacements are all closed goes to refinement, which closes it", () => {
  const split = { comments: [splitComment], states: states([[60, "open"], [119, "closed"], [120, "closed"]]) };

  for (const epics of [[60], []]) {
    const sent = epicGroup(superseded(119, 120), epics, split);

    assert.equal(sent.kind, "needs-refinement");
    assert.deepEqual(sent.reasons, ["issue #60 was split, and every issue that replaced it is closed, so refinement closes it"]);
  }
});

test("a split root stays held while it is closed, a replacement is open or unknown, or another reason holds it", () => {
  const comments = [splitComment];
  const held = [
    [superseded(119, 120), { comments, states: states([[60, "open"], [119, "closed"], [120, "open"]]) }],
    [superseded(119, 120), { comments, states: states([[60, "open"], [119, "closed"]]) }],
    [
      group("hold", { reasons: ["issue #60 is superseded by #119", "issue #60 is blocked by TychoHenzen/write-off#59"] }),
      { comments, states: states([[60, "open"], [119, "closed"]]) },
    ],
    [superseded(119), { comments: [{ ...splitComment, author_association: "NONE" }], states: states([[60, "open"], [119, "closed"]]) }],
    [superseded(119), { comments: [], states: states([[60, "open"], [119, "closed"]]) }],
    [group("hold"), { comments, states: states([[60, "open"]]) }],
    [superseded(119), { comments, states: states([[60, "closed"], [119, "closed"]]) }],
    [superseded(119), { comments, states: states([[119, "closed"]]) }],
  ];

  for (const [found, split] of held) {
    assert.equal(epicGroup(found, [60], split), found);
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

test("readEpics asks gh again after a TLS timeout and returns the epics", () => {
  const calls = [];
  const waits = [];
  const timeout = { status: 1, stdout: "", stderr: "net/http: TLS handshake timeout\n" };
  const spawn = (...call) => {
    calls.push(call);
    return calls.length === 1 ? timeout : { status: 0, stdout: JSON.stringify([{ number: 60 }]), stderr: "" };
  };
  const gh = epicGh({ spawn, pauses: [2000, 8000], pause: (milliseconds) => waits.push(milliseconds) });

  assert.deepEqual(readEpics("o/r", gh), [60]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1][1].slice(0, 2), ["issue", "list"]);
  assert.deepEqual(waits, [2000]);
});

test("readEpics names the search when gh keeps failing", () => {
  const spawn = () => ({ status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" });

  assert.throws(() => readEpics("o/r", epicGh({ spawn, pause: () => {} })), /gh could not list the Effort 13 - Epic issues: gh: Not Found \(HTTP 404\)/u);
});
