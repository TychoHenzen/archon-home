import { existsSync } from "node:fs";
import { join } from "node:path";
import { isNetworkFailure } from "../../archon-shared/scripts/network.mjs";
import { unlessDeferred } from "../../archon-shared/scripts/project-changed.mjs";
import { holdIssue } from "./hold.mjs";
import { runFailedStep, waitReason } from "./limit.mjs";
import { readJson } from "./pbi-io.mjs";
import { handoffReader } from "./pbi-route.mjs";
import { readQueue } from "./queue.mjs";
import { capped, routeRoot } from "./route.mjs";
import { continuingReview, reviewProgress } from "./review-progress.mjs";

const WORKER_PREFLIGHT = "preflight";
const RESUMED = "the run's discoveries post when the resumed run closes";
const limitReason = (limit) => (limit ? `${waitReason(limit)}; ${RESUMED}` : null);
const PROVIDER_LOST = /provider reported transient|provider plugin \S+ exited \(\S+\) before completing/iu;

function stoppedReason(dir) {
  const last = join(dir, "route.json");
  const route = existsSync(last) ? readJson(last) : null;
  return route?.action === "stop" ? (route.reason ?? "") : null;
}

function preflightReason(failed, number) {
  if (failed?.node !== WORKER_PREFLIGHT) return null;
  const said = failed.error || "Archon recorded no error for it";
  const error = said.split(/\r?\n/u)[0];
  return `the worker's ${WORKER_PREFLIGHT} failed before any step ran: ${error}; #${number} stays as it was`;
}

function outageReason(failed, number) {
  const dropped = failed && (isNetworkFailure(failed.error) || PROVIDER_LOST.test(failed.error));
  return dropped
    ? `${failed.node} lost its connection; #${number} stays as it was, and the next tick carries it on`
    : null;
}

function freshRoute({ classified, verdicts }, { queue, repository, number, past }) {
  const handoffOf = handoffReader(repository, number, classified);
  return routeRoot(queue, classified, { readiness: verdicts, history: past, issue: number, handoffOf });
}

const left = (number, reason) => ({ fields: { parked: false, issue: number, reason }, code: 0 });

function staysReason({ dir, limit, failed, number }) {
  return stoppedReason(dir) ?? limitReason(limit) ?? preflightReason(failed, number) ?? outageReason(failed, number);
}

function holdOrLeave(root, { queued, failed, parks, reviewProgressOf }) {
  const { queue, repository, past, number, max } = root;
  const fresh = freshRoute(queued, { queue, repository, number, past });
  if (continuingReview(root, { failed, fresh }, reviewProgressOf)) {
    return left(number,
      "Original review findings made verified progress; the next merge tick continues the same review.");
  }
  const decision = capped(queue, fresh, { steps: past.filter((step) => step.issue === number).length, max, failed });
  if (!decision.park) return left(number, fresh.reason);
  const why = decision.named ? decision.blocked : `${decision.blocked} Archon's log of that run says why.`;
  const held = holdIssue({ repository, issue: number, reason: why }, parks);
  const fields = { parked: held.ok, issue: number, reason: decision.blocked, problem: held.problem ?? "" };
  return { fields, code: held.ok ? 0 : 1 };
}

export function settleRoot(root, seams = {}) {
  const { queueOf = readQueue, parks, failedOf = runFailedStep, reviewProgressOf = reviewProgress } = seams;
  const { queue, repository, dir, number, limit } = root;
  const failed = failedOf();
  const stays = staysReason({ dir, limit, failed, number });
  if (stays !== null) return left(number, stays);
  const unread = (reason) => left(number, `${reason}; the root stays unparked`);
  const read = () => queueOf({ queue, repository, dir, only: number });
  const queued = unlessDeferred(read, unread);
  return queued.fields ? queued : holdOrLeave(root, { queued, failed, parks, reviewProgressOf });
}
