// Runs a read-only command again when it failed for a reason that passes on its own, such as a TLS
// handshake timeout while the machine is paging. dod-guard's closure snapshot retries its own GitHub
// reads the same way, and this module uses that snapshot's list of passing failures so the two agree.
import { importDodGuard } from "./dod-guard.mjs";

const { isTransientFailure, RETRY_PAUSES_MS, sleep } = await importDodGuard(
  "skills",
  "complete-pr",
  "scripts",
  "lib",
  "snapshot-retry.mjs",
);

// gh and linked-project.mjs both print a failure on stderr. Stdout is left out because it carries the
// answer, and an answer that quotes "HTTP 502", such as a review body, must not be asked again.
function failureText(reply) {
  return [reply.stderr, reply.error?.message].filter(Boolean).join("\n");
}

// Wraps a runner whose replies look like spawnSync's: { status, stdout, stderr }. Wrap only a runner that
// reads, because a write that failed half way must never run twice. The last reply comes back as it is,
// so the caller's own error message still says what failed.
export function retryingReads(run, { pauses = RETRY_PAUSES_MS, pause = sleep } = {}) {
  return (...call) => {
    let reply = run(...call);
    for (const milliseconds of pauses) {
      if (reply.status === 0 || !isTransientFailure(failureText(reply))) {
        return reply;
      }
      pause(milliseconds);
      reply = run(...call);
    }
    return reply;
  };
}
