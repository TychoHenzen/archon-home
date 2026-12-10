// Failures that say nothing about the work: the model provider or the network
// dropped the run. apply releases a park caused by one for another try.
// ASSUMPTION: these phrases are how Archon 0.14, its Claude provider, gh and
// git word such a failure. One worded otherwise is not released; the session
// reports it.

// Archon could not read the remote's default branch before the first node.
// Archon adds what git printed, if anything. When git names an answer from
// the remote (no such repository, a refused login, a remote that is not a
// repository), the setup failed, not the network.
const LS_REMOTE =
  /Cannot detect default branch\b[\s\S]*\bgit\b[\s\S]*\bls-remote\b/iu;
const REMOTE_ANSWERED = new RegExp(
  [
    "does not appear to be a git repository",
    "Repository not found",
    "Authentication failed",
    "Permission denied",
    "could not read Username",
    "returned error: 4\\d\\d",
  ].join("|"),
  "iu",
);

const DROPPED = [
  // Archon's own verdict on an agent node. Archon already judged the failure
  // a drop, so a new provider wording after it needs no change here.
  /provider reported transient/iu,
  /provider stream ended/iu,
  /rate.?limit/iu,
  /overloaded/iu,
  /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/u,
  /\bHTTP 50[234]\b/iu,
  /\b50[234] (?:Bad Gateway|Service Unavailable|Gateway Timeout)\b/iu,
  /TLS handshake timeout/iu,
  /error connecting to api\.github\.com/iu,
];

// Whether a failed run's error says the provider or the network dropped it.
export const isTransient = (error) =>
  DROPPED.some((pattern) => pattern.test(error)) ||
  (LS_REMOTE.test(error) && !REMOTE_ANSWERED.test(error));
