// Waiting out a lost connection (an outage on 2026-12-15 failed some 60 queue
// runs in half a day, each a card in the owner's attention queue that asked
// for nothing the owner could do).
//
// A scheduled run's first node waits here until GitHub answers, and then goes
// on. The waiting run still holds its queue, so the trigger's later fires skip
// and no run piles up behind it. A connection lost further on ends a queue's
// tick busy (unlessOffline), and the next tick waits in its first node.
//
// This module imports nothing that reads dod-guard, because it runs before the
// run has a pin (dod-guard-copy.mjs).
import { spawnSync } from "node:child_process";
import process from "node:process";
import { runCli } from "./cli.mjs";

// ASSUMPTION: these are the words git, gh, Node and Archon's provider use for a
// connection that failed, taken from the failed runs of December 2026. An
// answer is not here and still fails the run: a refusal, such as HTTP 403 or a
// missing scope, and a server error, such as HTTP 504, which one query can get
// every time (gh-read.mjs tries that again a few times). Neither is
// ECONNREFUSED, which a program on this machine can cause.
const NETWORK = [
  // git, through curl
  /Could not resolve host/iu,
  /\b(?:Recv|Send) failure\b/u,
  /Failed to connect to \S+ port/iu,
  /Could not connect to server/iu,
  /Connection (?:was |has been )?(?:reset|refused|aborted|timed out)/iu,
  /Operation timed out|SSL connection timeout|SSL_ERROR_SYSCALL/iu,
  /unexpected disconnect while reading sideband|\bearly EOF\b/iu,
  // Windows's own words, which gh and git pass on
  /\bwsarecv\b|\bwsasend\b|\bconnectex\b|forcibly closed by the remote host/iu,
  // Archon's limit on the listing it makes before a run starts
  /\bls-remote\b[^\n]{0,80}\btimed out\b/iu,
  // gh. Bash says "unexpected EOF while looking for" of a script it cannot read.
  /TLS handshake timeout|unexpected EOF(?! while looking)|no such host|i\/o timeout/iu,
  /error connecting to api\.github\.com/iu,
  // Node and the model's provider
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ENETUNREACH|EHOSTUNREACH)\b/u,
];

const textOf = (error) =>
  [error?.message ?? error, error?.stderr].filter(Boolean).map(String).join("\n");

// Whether `error`, an Error or a failed command's text, says the connection
// failed rather than that GitHub refused something.
export function isNetworkFailure(error) {
  const text = textOf(error);
  return NETWORK.some((pattern) => pattern.test(text));
}

// ASSUMPTION: 12 hours outlast a night without internet. A run that waited
// that long fails, because then the owner has something to look at. The nodes
// that wait set a timeout an hour longer than this (network.test.mjs).
export const WAIT_MS = 12 * 3_600_000;

// ASSUMPTION: a git command that talks to GitHub for four minutes hangs on a
// connection that died under it, so it is stopped and counts as lost. A first
// clone takes about one. Two in a row stay under the age at which copy-lock.mjs
// breaks a lock.
export const GIT_MS = 4 * 60_000;

// Each try comes 30 to 90 seconds after the last, at random, so that the
// dozen runs that wait do not all start work in the second the connection
// returns: that many at once made the laptop page on 2026-12-05.
const PAUSE_MS = 30_000;
const SPREAD_MS = 60_000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const CLOCK = {
  now: Date.now,
  pause: () => sleep(PAUSE_MS + Math.random() * SPREAD_MS),
  say: (line) => process.stderr.write(`${line}\n`),
};

const firstLine = (error) => textOf(error).trim().split(/\r?\n/u)[0].slice(0, 300);

// Runs `work` again until the connection carries it, and returns its result.
// Any other failure is thrown at once, and so is the connection's once
// `limitMs` has passed. `work` must be safe to run twice.
export function waitOutOutage(work, { limitMs = WAIT_MS, ...seams } = {}) {
  const { now, pause, say } = { ...CLOCK, ...seams };
  const start = now();
  let waiting = false;
  for (;;) {
    try {
      const result = work();
      if (waiting) {
        say(`the connection is back after ${Math.round((now() - start) / 60_000)} minutes`);
      }
      return result;
    } catch (error) {
      if (!isNetworkFailure(error) || now() - start >= limitMs) {
        throw error;
      }
      if (!waiting) {
        say(`GitHub could not be reached, so this run waits for the connection: ${firstLine(error)}`);
      }
      waiting = true;
      pause();
    }
  }
}

// Every reason a tick that lost its connection gives starts this way, so
// daily-review can count the ticks it cost.
export const OFFLINE = "The connection to GitHub was lost";

// Runs `work`, and gives back `deferred(reason)` instead of throwing when the
// connection failed, as gh-budget.mjs's unlessShort does for a short budget.
export function unlessOffline(work, deferred) {
  try {
    return work();
  } catch (error) {
    if (isNetworkFailure(error)) {
      return deferred(`${OFFLINE}, so this tick takes nothing and the next tick tries again`);
    }
    throw error;
  }
}

// `wait`, the first command of a scheduled workflow that takes no dod-guard
// pin: it ends once GitHub answers.
export function reachGitHub() {
  const url = "https://github.com/TychoHenzen/dod-guard.git";
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const reply = spawnSync("git", ["ls-remote", url, "HEAD"], { encoding: "utf8", env, timeout: GIT_MS });
  if (reply.error?.code === "ETIMEDOUT") {
    throw new Error(`git ls-remote ${url} timed out`);
  }
  if (reply.status !== 0) {
    throw new Error(`git ls-remote ${url} failed: ${reply.stderr || reply.error?.message}`);
  }
  return "";
}

runCli({
  url: import.meta.url,
  name: "network.mjs",
  commands: { wait: () => waitOutOutage(reachGitHub) },
});
