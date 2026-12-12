// #86: which comments on an issue read as the owner's replies, and which are
// records a session posts. The route, the queue, the keeps and the settle step
// that use them are pinned in reply-e1, reply-queue, reply-keeps and
// reply-settle.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isRecordBody, unreadReplies } from "./reply.mjs";
import { OWNER, RECORDS, REPLY } from "./testing/reply-fixtures.mjs";

test("a person's words read as a reply, a session's record never does", () => {
  for (const [what, body] of Object.entries(RECORDS)) {
    assert.equal(isRecordBody(body), true, what);
    assert.deepEqual(unreadReplies([OWNER(10, body)]), [], what);
  }
  const replies = [
    REPLY,
    "No, keep the old wording.\r\n\r\nThe new one is wrong.",
    "> ## Refinement decisions\n> 1. Wording: keep the new one.\n\n" +
      "Overruled: keep the old one.",
    "> <!-- pbi-answer state=used -->\n\nI meant the other file.",
    "See the <!-- aside --> in the first example.",
  ];
  for (const body of replies) {
    assert.equal(isRecordBody(body), false, body);
    assert.equal(unreadReplies([OWNER(10, body)]).length, 1, body);
  }
});

test("a comment from a stranger, and an empty one, is no reply", () => {
  const stranger = { id: 10, body: REPLY, author_association: "NONE" };
  const noAssociation = { id: 11, body: REPLY };
  const empty = OWNER(12, "  \n");
  assert.deepEqual(unreadReplies([stranger, noAssociation, empty]), []);
  const collaborator = { ...stranger, author_association: "COLLABORATOR" };
  assert.equal(unreadReplies([collaborator]).length, 1);
});
