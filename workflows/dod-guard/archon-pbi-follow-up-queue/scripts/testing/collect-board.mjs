// The Project the follow-up queue's collect tests read.
import { classify } from "../../../archon-pbi/scripts/queue.mjs";
import { followUpBody } from "../../../archon-pbi/scripts/testing/follow-up-body.mjs";
import { issue, item, REPO } from "../../../archon-pbi/scripts/testing/fake-project.mjs";

export const NOW = Date.parse("2026-12-12T12:00:00Z");

// Follow-up 7 follows #200, follow-up 8 follows #201, and root 1 is an
// ordinary Backlog issue, all on one Project.
export function board(extra = {}) {
  return classify({
    repository: REPO,
    defaultBranch: "main",
    today: "2026-12-12",
    items: [item(1, "Backlog"), item(7, "Backlog"), item(8, "Todo")],
    issues: [
      issue(1),
      issue(7, { body: followUpBody({ first: "Follow-up of #200: the fix." }), ...extra[7] }),
      issue(8, { body: followUpBody({ first: "Follow-up of #201: the other fix." }), ...extra[8] }),
    ],
    pullRequests: [],
    branches: [],
  });
}

export const closed = (closedAt) => ({ state: "CLOSED", closedAt });
