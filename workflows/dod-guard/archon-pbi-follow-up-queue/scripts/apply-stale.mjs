// Re-read current issue state and its exact measurement before writes.
import { followUpOf, referenceOf } from "../../archon-pbi/scripts/result-follow-up.mjs";
import { listComments } from "../../archon-pbi/scripts/discoveries.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ASKED } from "./texts.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

function sameMeasurement(body, followUp) {
  const spec = followUpOf(body);
  return spec && spec.line === followUp.line && referenceOf(spec.follows) === followUp.follows;
}

const heldForOwner = (comments) => trustedRecords(comments, ASKED).length || parkedRecords(comments).length;

// A measurement can outlive the issue or its request. Recheck exact live state
// and the measured line before taking any action on a recorded verdict.
export function staleReason(run, repository, followUp) {
  const { issue } = followUp;
  const current = ghJson(run, ["issue", "view", String(issue), "--repo", repository, "--json", "state,body"],
    `reading current follow-up #${issue}`);
  if (current.state === "CLOSED") return `#${issue}: already closed; skipped stale verdict`;
  if (current.state !== "OPEN") throw new Error("current follow-up state is unreadable");
  if (!sameMeasurement(current.body, followUp)) {
    return `#${issue}: measured result changed; skipped stale verdict`;
  }
  const comments = listComments(run, repository, issue);
  if (heldForOwner(comments)) {
    return `#${issue}: now waits for the owner; skipped stale verdict`;
  }
  return "";
}
