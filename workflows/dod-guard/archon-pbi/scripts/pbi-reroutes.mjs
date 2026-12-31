// Durable resolver direction delivery for an individual stage.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "./pbi-io.mjs";
import { STAGE_ACTIONS } from "./pending.mjs";
import { REROUTE_FILE } from "./resolve.mjs";
import { oneLine } from "./route.mjs";

// The reroute a route that runs a stage hands that stage, as its place among
// the run's reroutes counted from 1, or 0 for none. Only the resolver's own
// `note` says whether a direction waits: the routed note adds the workflow's
// sentence naming its choice. With no direction, or a route that runs no
// stage, the reroute counts as followed now.
export function reroutedOf({ dir, reroutes, pending }, action) {
  if (!pending) {
    return 0;
  }
  if (STAGE_ACTIONS.has(action) && oneLine(pending.note)) {
    return reroutes.indexOf(pending) + 1;
  }
  // A route that stops leaves the reroute unfollowed; the run ends anyway.
  if (action !== "stop") {
    pending.followed = true;
    writeJson(join(dir, REROUTE_FILE), reroutes);
  }
  return 0;
}

// Records that the step which carried reroute number `rerouted` (see
// reroutedOf) ran, whatever it ended with: a stage that read the direction
// and then stopped did read it. A step that a usage limit cut off never
// reaches this, so the next route hands the direction over again.
export function markFollowed(dir, rerouted) {
  const reroutes = reroutesOf(dir);
  const sent = reroutes[Number(rerouted) - 1];
  if (!sent || sent.followed) {
    return;
  }
  sent.followed = true;
  writeJson(join(dir, REROUTE_FILE), reroutes);
}

export function reroutesOf(dir) {
  const file = join(dir, REROUTE_FILE);
  return existsSync(file) ? readJson(file) : [];
}
