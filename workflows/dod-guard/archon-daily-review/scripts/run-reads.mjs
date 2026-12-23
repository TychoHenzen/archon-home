// What collect reads from Archon's run listing.
import { archonJson } from "../../archon-shared/scripts/archon.mjs";

// The newest `limit` runs Archon lists, narrowed by the options in `extra`.
export function runsListed(run, extra, limit) {
  const args = ["workflow", "runs", "--all", "--json", "--verbose", ...extra, "--limit", String(limit)];
  return archonJson(run, args).runs;
}

// The pending and running runs Archon lists, whenever they began, up to a limit
// no machine reaches (a handful are live at once). Archon's `workflow status`
// lists running and paused runs but no pending one.
const LIVE_LIMIT = 400;
export const liveRuns = (run, self) =>
  ["pending", "running"].flatMap((status) =>
    runsListed(run, ["--status", status], LIVE_LIMIT).filter((r) => r.status === status && r.id !== self),
  );
