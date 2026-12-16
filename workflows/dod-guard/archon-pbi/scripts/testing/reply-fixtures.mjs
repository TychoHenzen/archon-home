// Fixtures the #86 reply tests share: one refined Todo root, #5, with the
// comments the hub holds, and a body for each record a session posts.

import { importDodGuard } from "../../../archon-shared/scripts/dod-guard.mjs";
import { adviceBody } from "../advice.mjs";
import { answerBody } from "../answers.mjs";
import { retryNote } from "../parks.mjs";
import { refMarker } from "../discoveries.mjs";
import { SPLIT } from "../epic.mjs";
import { followUpBody } from "../follow-up.mjs";
import { classify } from "../queue.mjs";
import { readBody } from "../reply.mjs";
import { RENDER_HELD } from "../spec.mjs";
import { issue, item, REPO } from "./fake-project.mjs";

const lib = (file) => importDodGuard("lib", file);
const { REFINED_BODY } = await lib("refined-body.test-support.mjs");
const { renderParkedRecord } = await lib("parked-record.mjs");
const { renderRefineRequest } = await lib("refine-request-record.mjs");

export const OWNER = (id, body) => ({ id, body, author_association: "OWNER" });
export const REPLY = "Decision 2: keep the old wording.";
export const AGAIN_REASON = "re-read the scope after #9 closes";
export const REFINE_AGAIN = renderRefineRequest({ reason: AGAIN_REASON });
export const PARKED = renderParkedRecord({
  blocked: "waits for the owner",
  unblocksWhen: "the owner answers",
});

export const projectWith = (comments, over = {}) => ({
  repository: REPO,
  defaultBranch: "main",
  today: "2026-11-23",
  items: [item(5, "Todo")],
  issues: [{ ...issue(5), body: REFINED_BODY, comments }],
  pullRequests: [],
  branches: [],
  ...over,
});
export const groupOf = (comments, over) =>
  classify(projectWith(comments, over)).groups[0];

// What the workflow and dod-guard post on a refined issue, each as its builder
// writes it. A session's comment must never read as the owner's reply.
export const RECORDS = {
  "the decisions list": "## Refinement decisions\n\n1. Wording: keep it.",
  "an answer the owner gave": answerBody("Keep the parser?", "No, drop it."),
  "a follow-up beside a hold": followUpBody("#9", "Check the parser again."),
  "a retry note": retryNote("the build stopped"),
  "a record of replies read": readBody(120),
  "a parked record": PARKED,
  "a refine request": REFINE_AGAIN,
  "a split record": `${SPLIT.heading}\n\n${SPLIT.marker}\n\n- #11`,
  "the advice on a hold": adviceBody("the build stopped twice"),
  "a render check": `${RENDER_HELD}\n## Render check\n\nThe frames lack E1.`,
  "a discovery's note": `${refMarker("12/100/0")}\nThe same defect shows.`,
};
