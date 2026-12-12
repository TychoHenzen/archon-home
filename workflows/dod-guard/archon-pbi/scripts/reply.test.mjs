// #86: an owner's plain reply on a refined Todo issue reaches refinement
// before the build starts, once, and nothing a session posts does the same.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { adviceBody } from "./advice.mjs";
import { answerBody, retryNote } from "./ask.mjs";
import { refMarker } from "./discoveries.mjs";
import { SPLIT } from "./epic.mjs";
import { followUpBody } from "./follow-up.mjs";
import { routeOf } from "./pbi.mjs";
import { noteOf, pendingFor, readPending, repliesRead } from "./pending.mjs";
import { classify } from "./queue.mjs";
import { isRecordBody, readBody, unreadReplies } from "./reply.mjs";
import { pickRoot, routeRoot, waitingRoots } from "./route.mjs";
import { RENDER_HELD } from "./spec.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { issue, item, REPO } from "./testing/fake-project.mjs";

const { REFINED_BODY } = await importDodGuard("lib", "refined-body.test-support.mjs");
const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");
const { renderRefineRequest } = await importDodGuard("lib", "refine-request-record.mjs");

const OWNER = (id, body) => ({ id, body, author_association: "OWNER" });
const REPLY = "Decision 2: keep the old wording.";

// One refined Todo root, #5, with the comments the hub holds.
const projectWith = (comments, over = {}) => ({
  repository: REPO,
  defaultBranch: "main",
  today: "2026-11-23",
  items: [item(5, "Todo")],
  issues: [{ ...issue(5), body: REFINED_BODY, comments }],
  pullRequests: [],
  branches: [],
  ...over,
});
const groupOf = (comments, over) => classify(projectWith(comments, over)).groups[0];

// What the workflow and dod-guard post on a refined issue, each as its builder
// writes it. A session's comment must never read as the owner's reply.
const RECORDS = {
  "the decisions list": "## Refinement decisions\n\n1. Wording: keep the new one, because the old one misleads.",
  "an answer the owner gave": answerBody("Keep the old parser?", "No, drop it."),
  "a follow-up beside a hold": followUpBody("#9", "Check the parser again."),
  "a retry note": retryNote("the build stopped"),
  "a record of replies read": readBody(120),
  "a parked record": renderParkedRecord({ blocked: "waits for the owner", unblocksWhen: "the owner answers" }),
  "a refine request": renderRefineRequest({ reason: "re-read the scope after #9 closes" }),
  "a split record": `${SPLIT.heading}\n\n${SPLIT.marker}\n\n- #11`,
  "the advice on a hold": adviceBody("the build stopped twice"),
  "a render check": `${RENDER_HELD}\n## Render check\n\nThe frames lack E1.`,
  "a discovery's note": `${refMarker("12/100/0")}\nThe same defect shows in the loader.\n\nFound by a run.`,
};

test("a person's words read as a reply, and every record a session posts reads as a record", () => {
  for (const [what, body] of Object.entries(RECORDS)) {
    assert.equal(isRecordBody(body), true, what);
    assert.deepEqual(unreadReplies([OWNER(10, body)]), [], what);
  }
  const replies = [
    REPLY,
    "No, keep the old wording.\r\n\r\nThe new one is wrong.",
    "> ## Refinement decisions\n> 1. Wording: keep the new one.\n\nOverruled: keep the old one.",
    "> <!-- pbi-answer state=used -->\n\nI meant the other file.",
    "See the <!-- aside --> in the first example.",
  ];
  for (const body of replies) {
    assert.equal(isRecordBody(body), false, body);
    assert.equal(unreadReplies([OWNER(10, body)]).length, 1, body);
  }
});

test("a comment from someone without write access, and an empty one, is no reply", () => {
  const stranger = { id: 10, body: REPLY, author_association: "NONE" };
  const noAssociation = { id: 11, body: REPLY };
  assert.deepEqual(unreadReplies([stranger, noAssociation, OWNER(12, "  \n")]), []);
  assert.equal(unreadReplies([{ ...stranger, author_association: "COLLABORATOR" }]).length, 1);
});

// E1: the owner posts "Decision 2: keep the old wording." on a refined Todo
// issue. The build queue does not start it, the refine queue takes it with the
// comment as direction, and once refinement has read it the same comment never
// sends the issue back again.
test("E1: a plain reply on a Todo issue goes to refinement with the reply as direction, once", (t) => {
  const hub = fakeIssue();
  post(hub, "## Refinement decisions\n\n1. Wording: keep the new one.");
  const decisions = hub.comments[0].id;
  const dir = scratch(t, "pbi-reply-");
  const route = (queue) =>
    routeOf(
      { queue, repository: REPO, dir, issue: "5", history: join(dir, "history.json") },
      { queueOf: () => ({ classified: classify(projectWith(hub.comments)), verdicts: new Map() }), pendingOf: (repository, number) => readPending(repository, number, hub.gh) },
    );

  const before = classify(projectWith(hub.comments));
  assert.equal(before.groups[0].kind, "eligible");
  assert.equal(pickRoot("build", before, new Map()).issue, 5);

  post(hub, REPLY);
  const reply = hub.comments.at(-1).id;
  assert.ok(reply > decisions);
  const sent = classify(projectWith(hub.comments));
  assert.equal(sent.groups[0].kind, "needs-refinement");
  assert.match(sent.groups[0].reasons.join(" "), new RegExp(`issue #5 has a reply from the owner after its latest refinement \\(comment ${reply}\\)`, "u"));
  assert.equal(pickRoot("build", sent, new Map()).issue, null, "the build queue does not start it");
  assert.equal(pickRoot("refine", sent, new Map()).issue, 5, "the refine queue takes it");

  const left = route("build");
  assert.deepEqual([left.action, left.at], ["stop", "refine"]);

  const refine = route("refine");
  assert.deepEqual([refine.action, refine.issue, refine.replies], ["refine", 5, reply]);
  assert.match(refine.note, new RegExp(`Comment ${reply}: Decision 2: keep the old wording\\.`, "u"));
  assert.match(refine.reason, /has a reply from the owner after its latest refinement/u);

  // The refine step advanced, so settle records the reply as read.
  const pick = { issue: 5, owner: "refine", replies: refine.replies };
  assert.equal(repliesRead(REPO, pick, { owner: "refine", outcome: "advanced" }, hub.gh), "");
  assert.equal(hub.comments.at(-1).body, readBody(reply));

  const back = classify(projectWith(hub.comments));
  assert.equal(back.groups[0].kind, "eligible");
  assert.equal(pickRoot("refine", back, new Map()).issue, null);
  assert.equal(pickRoot("build", back, new Map()).issue, 5, "the build queue's next pick starts the build");
  const built = route("build");
  assert.deepEqual([built.action, built.replies, built.note], ["next-ticket", 0, ""]);
  assert.deepEqual(route("refine").action, "stop");

  // A reply after that one sends the issue back again.
  post(hub, "Decision 3: drop it.");
  assert.equal(classify(projectWith(hub.comments)).groups[0].kind, "needs-refinement");
});

test("E1: the refine queue takes a replied Todo root while its Todo limit holds back other refinement", () => {
  const taken = {
    ...projectWith([OWNER(10, REPLY)]),
    items: [item(5, "Todo"), item(6, "Todo")],
    issues: [
      { ...issue(5), body: REFINED_BODY, comments: [OWNER(10, REPLY)] },
      { ...issue(6), body: "" },
    ],
  };
  const classified = classify(taken);
  const gate = "Todo roots ready for the build queue: 8 of 9 in Todo, at or above todo_limit 8";
  assert.deepEqual(
    classified.groups.map(({ rootIssueNumber, kind }) => [rootIssueNumber, kind]),
    [
      [5, "needs-refinement"],
      [6, "needs-refinement"],
    ],
  );
  assert.equal(pickRoot("refine", classified, new Map(), new Map(), gate).issue, 5);
  assert.equal(pickRoot("refine", classified, new Map(), new Map(), "").issue, 5);
  // A body that fails refinement still waits behind the limit.
  const failing = classify({ ...taken, issues: [{ ...taken.issues[0], comments: [] }, taken.issues[1]] });
  assert.equal(pickRoot("refine", failing, new Map(), new Map(), gate).issue, null);
});

test("Keeps: no comment a session posts sends a Todo issue back to refinement", () => {
  const comments = Object.values(RECORDS).map((body, index) => OWNER(100 + index, body));
  // The refine request and the parked record are dod-guard's own holds, so
  // leave them out of this issue and check the rest as one thread.
  const thread = comments.filter(({ body }) => !/^## (?:Parked|Refine again)/u.test(body));
  const group = groupOf(thread);
  assert.deepEqual([group.kind, group.replied], ["eligible", undefined]);
  assert.equal(pickRoot("build", classify(projectWith(thread)), new Map()).issue, 5);
});

test("Keeps: a Todo issue with no comment from the owner moves on to build", () => {
  const classified = classify(projectWith([]));
  assert.equal(classified.groups[0].kind, "eligible");
  assert.equal(pickRoot("build", classified, new Map()).issue, 5);
  assert.equal(pickRoot("refine", classified, new Map()).issue, null);
  const routed = routeRoot("build", classified, new Map(), [], 5);
  assert.deepEqual([routed.action, routed.reason], ["next-ticket", "Todo"]);
});

test("Keeps: a Refine again comment still sends a Todo issue back with its reason as direction", () => {
  const request = { ...OWNER(10, renderRefineRequest({ reason: "re-read the scope after #9 closes" })) };
  const group = groupOf([request]);
  assert.equal(group.kind, "needs-refinement");
  assert.match(group.reasons.join(" "), /issue #5 asks to be refined again: re-read the scope after #9 closes/u);
  assert.equal(group.replied, undefined);
  const classified = classify(projectWith([request]));
  assert.equal(pickRoot("build", classified, new Map()).issue, null);
  assert.equal(pickRoot("refine", classified, new Map()).issue, 5);
  assert.match(routeRoot("refine", classified, new Map(), [], 5).reason, /asks to be refined again/u);
});

// Design decision 2: a reply after the build has started neither stops nor
// restarts it.
test("a reply on an In Progress issue, or on a Todo issue with its own branch, changes nothing", () => {
  const started = classify(
    projectWith([OWNER(10, REPLY)], { items: [item(5, "In Progress")], branches: [{ name: "codex/5-x", openPullRequest: true }] }),
  );
  assert.equal(started.groups[0].kind, "in-progress");
  assert.equal(started.groups[0].replied, undefined);

  const stalled = classify(projectWith([OWNER(10, REPLY)], { branches: [{ name: "codex/5-x", openPullRequest: false }] }));
  const [five] = stalled.groups;
  assert.deepEqual([five.kind, five.unfinishedTodo, five.replied], ["hold", true, undefined]);
  assert.equal(pickRoot("build", stalled, new Map()).issue, 5);
});

test("a held Todo root stays held and a Backlog root is left to its own refinement", () => {
  const parked = renderParkedRecord({ blocked: "waits for the owner", unblocksWhen: "the owner answers" });
  const held = groupOf([OWNER(10, parked), OWNER(11, REPLY)]);
  assert.equal(held.kind, "hold");
  const backlog = classify(projectWith([OWNER(10, REPLY)], { items: [item(5, "Backlog")] })).groups[0];
  assert.deepEqual([backlog.kind, backlog.replied], ["eligible", undefined]);
});

test("the replies reach only a refine step, and its note carries the owner's own words", () => {
  const hub = fakeIssue();
  post(hub, REPLY);
  post(hub, "Also, the title is wrong.\n\nFix it.");
  const read = () => readPending(REPO, 5, hub.gh);
  const refine = pendingFor("refine", 5, read);
  assert.equal(refine.replies.id, hub.comments.at(-1).id);
  for (const action of ["next-ticket", "assess"]) {
    assert.equal(pendingFor(action, 5, read).replies, null, action);
  }
  assert.equal(pendingFor("stop", 5, read).replies, null);

  const noted = noteOf(refine, "Fix the plan.");
  assert.equal(noted.replies, refine.replies.id);
  assert.match(noted.note, /Decision 2: keep the old wording\. Comment \d+: Also, the title is wrong\. Fix it\. Fix the plan\.$/u);
  assert.deepEqual(noteOf({ answer: null, followUp: null }, ""), { note: "", answer: 0, follow_up: 0, replies: 0 });
});

test("settle records the replies only once a refine step advanced", () => {
  const hub = fakeIssue();
  post(hub, REPLY);
  const upto = hub.comments.at(-1).id;
  const pick = { issue: 5, owner: "refine", replies: upto };
  for (const outcome of ["blocked", "closed"]) {
    assert.equal(repliesRead(REPO, pick, { owner: "refine", outcome }, hub.gh), "");
    assert.equal(hub.comments.length, 1, `${outcome} leaves the reply unread`);
  }
  assert.equal(repliesRead(REPO, { ...pick, replies: 0 }, { owner: "refine", outcome: "advanced" }, hub.gh), "");
  assert.equal(repliesRead(REPO, pick, { owner: "next-ticket", outcome: "advanced" }, hub.gh), "");
  assert.equal(hub.comments.length, 1);

  assert.equal(repliesRead(REPO, pick, { owner: "refine", outcome: "advanced" }, hub.gh), "");
  assert.equal(hub.comments.length, 2);
  assert.deepEqual(unreadReplies(hub.comments), []);
});

test("a post that fails leaves the replies unread and says so", () => {
  const refused = () => {
    throw new Error("gh api failed: HTTP 502");
  };
  const said = repliesRead(REPO, { issue: 5, owner: "refine", replies: 7 }, { owner: "refine", outcome: "advanced" }, refused);
  assert.match(said, /^the owner's replies stay unread, so the next refinement reads them again: gh api failed: HTTP 502$/u);
});

test("a reply posted while refinement ran is still unread afterwards", () => {
  const hub = fakeIssue();
  post(hub, REPLY);
  const read = readPending(REPO, 5, hub.gh).replies;
  post(hub, "Decision 3: drop it.");
  repliesRead(REPO, { issue: 5, owner: "refine", replies: read.id }, { owner: "refine", outcome: "advanced" }, hub.gh);
  const left = unreadReplies(hub.comments);
  assert.deepEqual(left.map(({ body }) => body), ["Decision 3: drop it."]);
});

test("a replied root counts as waiting for refinement, never as ready to build", () => {
  const classified = classify(projectWith([OWNER(10, REPLY)]));
  const counts = waitingRoots(classified);
  assert.deepEqual([counts.build, counts.refine, counts.todo], [0, 1, 1]);
});
