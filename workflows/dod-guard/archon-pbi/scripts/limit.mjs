// Archon pauses a run whose node hit the provider's usage or rate limit, and
// at the reset it resumes the run and runs every failed node again. A stage
// stopped that way has not failed, so its root stays unparked for the
// resumed run to carry on. Only the run's log names a failure's class; the
// node outcome listing carries its text alone, and keeps a failure the run
// has already waited out.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const LIMITS = new Set(["quota_exhausted", "rate_limited"]);

// Each start or resume of the run begins one attempt.
const ATTEMPT = new Set(["workflow_start", "workflow_resume"]);

function eventOf(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// The first node a provider limit stopped since the run last started or
// resumed, with the time the limit resets ("" when the provider gave none),
// or null. `log` is the run's JSONL log.
export function limitStop(log) {
  let stop = null;
  for (const event of log.split(/\r?\n/u).map(eventOf)) {
    if (ATTEMPT.has(event?.type)) {
      stop = null;
      continue;
    }
    const failure = event?.type === "node_error" ? event.execution?.lifecycle?.providerFailure : undefined;
    if (stop === null && LIMITS.has(failure?.class)) {
      stop = { node: String(event.step ?? ""), until: failure.resetAt ?? "" };
    }
  }
  return stop;
}

// Archon gives every bash node LOG_DIR and WORKFLOW_ID, and writes the run's
// log to <LOG_DIR>/<WORKFLOW_ID>.jsonl. Outside a run there is no log.
export function runLimitStop(env = process.env) {
  const { LOG_DIR: dir, WORKFLOW_ID: id } = env;
  const path = dir && id ? join(dir, `${id}.jsonl`) : "";
  return path && existsSync(path) ? limitStop(readFileSync(path, "utf8")) : null;
}

export function waitReason({ node, until }) {
  const resume = until ? `, which resets at ${until}; Archon resumes this run then` : "; Archon resumes this run once it resets";
  return `${node} hit the provider's usage or rate limit${resume}, so the root stays unparked`;
}
