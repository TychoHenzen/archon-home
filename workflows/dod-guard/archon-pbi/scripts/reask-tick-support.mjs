import { existsSync, readFileSync } from "node:fs";
import { LOW_MEMORY } from "../../archon-shared/scripts/memory.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function pickWritten(chosen) {
  return chosen && existsSync(chosen) ? readJson(chosen) : null;
}

const SKIPS = "the sweep skips this tick too, rather than read the Project";

// Why reask skips a tick whose pick lost its connection or ran out of time.
export function lateSweep(chosen) {
  const { offline, changed, ranOut, reason } = pickWritten(chosen) ?? {};
  if (offline || changed) return reason;
  return ranOut ? `${reason}; ${SKIPS} on a machine this slow` : "";
}

// Why reask skips a tick whose pick found the machine low on memory.
export function memorySweep(chosen) {
  const { reason } = pickWritten(chosen) ?? {};
  const low = typeof reason === "string" && reason.startsWith(LOW_MEMORY);
  return low ? `${reason}; ${SKIPS}` : "";
}

// Why this tick sweeps nothing, or "".
export function skipOf({ workflow, chosen, "pick-only": pickOnly = "false" }, busy) {
  if (pickOnly === "true") return "a pick-only run writes nothing";
  return lateSweep(chosen) || memorySweep(chosen) || busy(workflow);
}
