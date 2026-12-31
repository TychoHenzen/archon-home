// The queue classifier's group ownership and dependency enrichment.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { lineup } from "./ahead.mjs";
import { queueGroup } from "./queue-group.mjs";
import { detachDelivered, leftOut } from "./split.mjs";
import { summarizer } from "./queue-summary.mjs";
import { aheadOf, onlyItsBranch } from "./queue-holds.mjs";

const { classifyQueue } = await importDodGuard("lib", "queue-classifier.mjs");
const { localDate } = await importDodGuard("lib", "friction-log.mjs");

// Classify a complete snapshot, then enrich group ownership and waits.
export function classify(input, { flow = "plan", repository = "" } = {}) {
  const taken = detachDelivered({ items: [], issues: [], pullRequests: [], branches: [], ...input });
  const today = taken.today ?? localDate(new Date());
  const { groups, missingEvidence } = classifyQueue(taken, { today });
  const states = new Map(taken.issues.map(({ number, state }) => [number, String(state ?? "").toLowerCase()]));
  const summarize = summarizer({ flow, repository, epics: taken.epics ?? [], states });
  const line = lineup(taken);
  let unblocked = null;
  const freed = () => {
    if (unblocked === null) {
      const issues = taken.issues.map((found) =>
        Array.isArray(found.blockedBy)
          ? { ...found, blockedBy: found.blockedBy.filter((blocker) => !line.nextToBuild(blocker)) }
          : found,
      );
      unblocked = new Map(
        classifyQueue({ ...taken, issues }, { today }).groups.map((found) => [found.rootIssueNumber, found]),
      );
    }
    return unblocked;
  };
  return {
    groups: groups.map(found => queueGroup(found, {
      taken, today, summarize, line, freed, onlyItsBranch, aheadOf, leftOut,
    })),
    missingEvidence,
    branches: taken.branches,
  };
}
