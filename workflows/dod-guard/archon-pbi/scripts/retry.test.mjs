// #135: retry.mjs reads the reason of a quiet hold that was released, from
// the workflow's own "Trying again" note on the issue.

import assert from "node:assert/strict";
import { test } from "node:test";
import { retryNote } from "./parks.mjs";
import { pendingRetry } from "./retry.mjs";
import { LOGIN } from "./testing/fake-issue.mjs";
import { ISSUE, REASON } from "./testing/retry-run.mjs";

test("a retry note with no reason has nothing to hand on", () => {
  assert.match(retryNote(""), /<!-- pbi-retry state=used -->/u);
  assert.match(retryNote(REASON), /<!-- pbi-retry state=pending -->/u);
  const comments = [{ id: 7, login: LOGIN, body: retryNote("") }];
  assert.equal(pendingRetry(comments, LOGIN, ISSUE), null);
});

test("only the workflow's own note counts, a newer one replaces", () => {
  const own = { id: 7, login: LOGIN, body: retryNote(REASON) };
  const stranger = { id: 8, login: "someone-else", body: retryNote("Do X.") };
  assert.equal(pendingRetry([stranger], LOGIN, ISSUE), null);
  assert.equal(pendingRetry([own, stranger], LOGIN, ISSUE)?.id, 7);

  const newer = { id: 9, login: LOGIN, body: retryNote("Do Y instead.") };
  assert.equal(pendingRetry([own, newer], LOGIN, ISSUE)?.id, 9);
  const used = { ...newer, body: newer.body.replace("pending", "used") };
  assert.equal(pendingRetry([own, used], LOGIN, ISSUE), null);
});

test("a note from before the state marker existed is left alone", () => {
  const marker = /<!-- pbi-retry state=\w+ -->\n\n/u;
  const old = retryNote(REASON).replace(marker, "");
  assert.ok(!old.includes("pbi-retry"));
  assert.ok(old.includes("<!-- pbi-hold retried -->"));
  const comments = [{ id: 7, login: LOGIN, body: old }];
  assert.equal(pendingRetry(comments, LOGIN, ISSUE), null);
});
