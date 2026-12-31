import { openingStageName } from "./route.mjs";
import { resultOf } from "./step-build-result.mjs";

function findingContext(pick) {
  return pick.owner === "fix-pr-review" && pick.finding_ids
    ? { pull_request: pick.pull_request, finding_ids: pick.finding_ids } : {};
}

function failedRefinement(raw, failed) {
  if (raw.pick.owner !== "refine" || raw.spec !== null || failed?.node !== "root__refine-spec") return null;
  return {
    outcome: "blocked",
    blocked: `refine-spec failed: ${failed.error}`,
    unblocks_when: "Someone fixes the refinement failure and retries the issue.",
  };
}

export function stepOf(raw, failed = null) {
  const { owner, issue } = raw.pick;
  const result = failedRefinement(raw, failed) ?? resultOf(raw);
  const outcome =
    result ??
    {
      outcome: "blocked",
      blocked:
        `${openingStageName(owner)} on #${issue} ended without reporting a result, ` +
        "so the workflow cannot tell what it did.",
      unblocks_when: "Someone reads the run's log to see why the stage ended early, and fixes that.",
    };
  return {
    issue,
    owner,
    outcome: outcome.outcome,
    blocked: outcome.blocked ?? "",
    unblocks_when: outcome.unblocks_when ?? "",
    summary: outcome.summary ?? "",
    question: outcome.question ?? "",
    note: raw.pick.note ?? "",
    ...(raw.pick.head_sha ? { pull_request: raw.pick.pull_request, head_sha: raw.pick.head_sha } : {}),
    ...findingContext(raw.pick),
  };
}
