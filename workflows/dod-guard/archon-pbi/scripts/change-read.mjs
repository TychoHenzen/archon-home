// The GitHub change check is subject to the same deadline as the pick.
import { spawnSync } from "node:child_process";
import { ghCalls, sleep } from "../../archon-shared/scripts/gh-read.mjs";
import { stoppedLate, timeoutFor, waitingFor } from "./deadline.mjs";

const failure = (_args, said) => `gh could not read what changed on GitHub: ${said}`;
const ghRead = ghCalls({ failure });

// Recalculate the child timeout on every retry, including after its pause.
function timedRead(deadline, spawn) {
  return ghCalls({
    failure,
    spawn: (command, args, options) => {
      const timeout = timeoutFor(deadline);
      const reply = spawn(command, args, { ...options, timeout });
      const late = stoppedLate(reply.error, deadline);
      if (late) throw late;
      return reply;
    },
    pause: (ms) => sleep(Math.min(ms, timeoutFor(deadline))),
  });
}

export function readChange(args, { gh, deadline = null, spawn = spawnSync } = {}) {
  const read = gh ?? (deadline === null ? ghRead : timedRead(deadline, spawn));
  return waitingFor(deadline, "the GitHub change check", () => {
    timeoutFor(deadline);
    const response = read(args);
    timeoutFor(deadline);
    return response;
  });
}
