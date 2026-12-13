// #86: the owner's replies reach only a refine step, and settle records them
// as read only once that step advanced.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  noteOf,
  pendingFor,
  readPending,
  repliesRead,
  settleMarks,
} from "./pending.mjs";
import { unreadReplies } from "./reply.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { REPO } from "./testing/fake-project.mjs";
import { REPLY } from "./testing/reply-fixtures.mjs";

const advanced = { owner: "refine", outcome: "advanced" };
const pickAt = (replies) => ({ issue: 5, owner: "refine", replies });
// A gh that GitHub refuses every write of.
const refused = () => {
  throw new Error("gh api failed: HTTP 502");
};

test("only a refine step gets the replies, with the owner's words", () => {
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
  const words = "Decision 2: keep the old wording\\. Comment \\d+: ";
  const said = "Also, the title is wrong\\. Fix it\\. Fix the plan\\.";
  assert.match(noted.note, new RegExp(`${words}${said}$`, "u"));
  const none = noteOf({ answer: null, followUp: null }, "");
  const ids = { answer: 0, follow_up: 0, retry_note: 0, replies: 0 };
  assert.deepEqual(none, { note: "", ...ids });
});

test("settle records the replies only once a refine step advanced", () => {
  const hub = fakeIssue();
  post(hub, REPLY);
  const pick = pickAt(hub.comments.at(-1).id);
  const settled = (step, over = {}) =>
    repliesRead(REPO, { ...pick, ...over }, step, hub.gh);
  for (const outcome of ["blocked", "closed"]) {
    assert.equal(settled({ owner: "refine", outcome }), "");
    assert.equal(hub.comments.length, 1, `${outcome} leaves the reply unread`);
  }
  assert.equal(settled(advanced, { replies: 0 }), "");
  assert.equal(settled({ owner: "next-ticket", outcome: "advanced" }), "");
  assert.equal(hub.comments.length, 1);

  assert.equal(settled(advanced), "");
  assert.equal(hub.comments.length, 2);
  assert.deepEqual(unreadReplies(hub.comments), []);
});

test("a post that fails leaves the replies unread and says so", () => {
  const said = repliesRead(REPO, pickAt(7), advanced, refused);
  const stay =
    "the owner's replies stay unread, so the next refinement reads them again";
  assert.match(said, new RegExp(`^${stay}: gh api failed: HTTP 502$`, "u"));
});

test("settleMarks lists the answer and the replies that stay pending", () => {
  const pick = { ...pickAt(7), answer: 3 };
  const run = refused;
  const said = settleMarks({ repository: REPO, pick, step: advanced, run });
  const [answer, replies] = said.split("; ");
  assert.match(answer, /^the owner's answer stays marked pending.*HTTP 502$/u);
  assert.match(replies, /^the owner's replies stay unread.*HTTP 502$/u);
  const idle = { repository: REPO, pick: null, step: advanced, run };
  assert.equal(settleMarks(idle), "");
});

test("a reply posted while refinement ran is still unread afterwards", () => {
  const hub = fakeIssue();
  post(hub, REPLY);
  const read = readPending(REPO, 5, hub.gh).replies;
  post(hub, "Decision 3: drop it.");
  repliesRead(REPO, pickAt(read.id), advanced, hub.gh);
  const left = unreadReplies(hub.comments);
  assert.deepEqual(left.map(({ body }) => body), ["Decision 3: drop it."]);
});
