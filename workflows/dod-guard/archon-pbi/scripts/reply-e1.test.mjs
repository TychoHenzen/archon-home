// E1: the owner posts "Decision 2: keep the old wording." on a refined Todo
// issue. The build queue does not start it, the refine queue takes it with the
// comment as direction, and once refinement has read it the same comment never
// sends the issue back again.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { routeOf } from "./pbi-route.mjs";
import { readPending, repliesRead } from "./pending.mjs";
import { classify } from "./queue.mjs";
import { readBody } from "./reply.mjs";
import { pickRoot } from "./route.mjs";
import { fakeIssue, post } from "./testing/fake-issue.mjs";
import { REPO } from "./testing/fake-project.mjs";
import { projectWith, REPLY } from "./testing/reply-fixtures.mjs";

const NAME =
  "E1: a plain reply on a Todo issue goes to refinement with the reply " +
  "as direction, once";
const WHY = "has a reply from the owner after its latest refinement";
const advanced = { owner: "refine", outcome: "advanced" };

test(NAME, (t) => {
  const hub = fakeIssue();
  post(hub, "## Refinement decisions\n\n1. Wording: keep the new one.");
  const decisions = hub.comments[0].id;
  const dir = scratch(t, "pbi-reply-");
  const seams = {
    queueOf: () => ({
      classified: classify(projectWith(hub.comments)),
      verdicts: new Map(),
    }),
    pendingOf: (repository, number) => readPending(repository, number, hub.gh),
  };
  const route = (queue) => {
    const history = join(dir, "history.json");
    const args = { queue, repository: REPO, dir, issue: "5", history };
    return routeOf(args, seams);
  };
  const none = new Map();

  const before = classify(projectWith(hub.comments));
  assert.equal(before.groups[0].kind, "eligible");
  assert.equal(pickRoot("build", before, { readiness: none }).issue, 5);

  post(hub, REPLY);
  const reply = hub.comments.at(-1).id;
  assert.ok(reply > decisions);
  const sent = classify(projectWith(hub.comments));
  assert.equal(sent.groups[0].kind, "needs-refinement");
  const reasons = sent.groups[0].reasons.join(" ");
  const shown = new RegExp(`issue #5 ${WHY} \\(comment ${reply}\\)`, "u");
  assert.match(reasons, shown);
  assert.equal(pickRoot("build", sent, { readiness: none }).issue, null, "build skips it");
  assert.equal(pickRoot("refine", sent, { readiness: none }).issue, 5, "refine takes it");

  const left = route("build");
  assert.deepEqual([left.action, left.at], ["stop", "refine"]);

  const refine = route("refine");
  assert.deepEqual(
    [refine.action, refine.issue, refine.replies],
    ["refine", 5, reply],
  );
  assert.match(
    refine.note,
    new RegExp(`Comment ${reply}: Decision 2: keep the old wording\\.`, "u"),
  );
  assert.match(refine.reason, new RegExp(WHY, "u"));

  // The refine step advanced, so settle records the reply as read.
  const pick = { issue: 5, owner: "refine", replies: refine.replies };
  assert.equal(repliesRead(REPO, pick, advanced, hub.gh), "");
  assert.equal(hub.comments.at(-1).body, readBody(reply));

  const back = classify(projectWith(hub.comments));
  assert.equal(back.groups[0].kind, "eligible");
  assert.equal(pickRoot("refine", back, { readiness: none }).issue, null);
  assert.equal(pickRoot("build", back, { readiness: none }).issue, 5, "build starts it now");
  const built = route("build");
  assert.deepEqual(
    [built.action, built.replies, built.note],
    ["next-ticket", 0, ""],
  );
  assert.deepEqual(route("refine").action, "stop");

  // A reply after that one sends the issue back again.
  post(hub, "Decision 3: drop it.");
  const again = classify(projectWith(hub.comments));
  assert.equal(again.groups[0].kind, "needs-refinement");
});
