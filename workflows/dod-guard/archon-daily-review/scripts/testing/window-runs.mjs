// Runs spread over time, for the tests of the window collect reads.
import { run } from "./runs.mjs";

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const NOW = Date.parse("2026-11-25T00:00:00Z");

// `count` runs, newest first as Archon lists them, one every `everyMs`, the
// newest `startMs` before NOW. The oldest `failed` of them failed.
export function runsBack(count, { everyMs, startMs = everyMs, failed = 0 }) {
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(NOW - startMs - index * everyMs).toISOString();
    const status = index >= count - failed ? "failed" : "completed";
    return run({ at, status });
  });
}
