// #86: what must keep working. No comment a session posts sends a Todo issue
// back to refinement, an issue with no owner comment moves on to build, and a
// Refine again comment still sends it back with its reason as direction.

import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./queue.mjs";
import { pickRoot, routeRoot } from "./route.mjs";
import {
  AGAIN_REASON,
  groupOf,
  OWNER,
  projectWith,
  RECORDS,
  REFINE_AGAIN,
} from "./testing/reply-fixtures.mjs";

const SESSION =
  "Keeps: no comment a session posts sends a Todo issue back to refinement";
const NO_COMMENT =
  "Keeps: a Todo issue with no comment from the owner moves on to build";
const AGAIN =
  "Keeps: a Refine again comment still sends a Todo issue back " +
  "with its reason as direction";

test(SESSION, () => {
  const comments = Object.values(RECORDS).map((body, i) =>
    OWNER(100 + i, body),
  );
  // The refine request and the parked record are dod-guard's own holds, so
  // leave them out of this issue and check the rest as one thread.
  const hold = /^## (?:Parked|Refine again)/u;
  const thread = comments.filter(({ body }) => !hold.test(body));
  const group = groupOf(thread);
  assert.deepEqual([group.kind, group.replied], ["eligible", undefined]);
  const picked = pickRoot("build", classify(projectWith(thread)), { readiness: new Map() });
  assert.equal(picked.issue, 5);
});

test(NO_COMMENT, () => {
  const classified = classify(projectWith([]));
  assert.equal(classified.groups[0].kind, "eligible");
  assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, 5);
  assert.equal(pickRoot("refine", classified, { readiness: new Map() }).issue, null);
  const routed = routeRoot("build", classified, { readiness: new Map(), history: [], issue: 5 });
  assert.deepEqual([routed.action, routed.reason], ["next-ticket", "Todo"]);
});

test(AGAIN, () => {
  const request = OWNER(10, REFINE_AGAIN);
  const group = groupOf([request]);
  assert.equal(group.kind, "needs-refinement");
  const asks = new RegExp(`issue #5 asks to be refined again: ${AGAIN_REASON}`);
  assert.match(group.reasons.join(" "), asks);
  assert.equal(group.replied, undefined);
  const classified = classify(projectWith([request]));
  assert.equal(pickRoot("build", classified, { readiness: new Map() }).issue, null);
  assert.equal(pickRoot("refine", classified, { readiness: new Map() }).issue, 5);
  const routed = routeRoot("refine", classified, { readiness: new Map(), history: [], issue: 5 });
  assert.match(routed.reason, /asks to be refined again/u);
});
