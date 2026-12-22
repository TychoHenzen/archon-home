// Runs a read-only command again when it failed for a reason that passes on its own, such as a TLS
// handshake timeout while the machine is paging. Every GitHub read the queues' scripts make through gh
// or through linked-project.mjs comes through here. The closure snapshot is dod-guard's own script and
// retries its reads itself, and this module uses that snapshot's list of passing failures and its
// pauses, so the two agree. A write runs once here, whatever it answers; a move that is safe to run twice
// can ask retry-move.mjs to try it again.
import { spawnSync } from "node:child_process";
import { importDodGuard } from "./dod-guard.mjs";
import { countRequests } from "./gh-tally.mjs";
import { isNetworkFailure } from "./network.mjs";
import { saysNoMemory, shortageLine } from "./shortage.mjs";

const { isTransientFailure: snapshotRetries, RETRY_PAUSES_MS, sleep } = await importDodGuard(
  "skills",
  "complete-pr",
  "scripts",
  "lib",
  "snapshot-retry.mjs",
);

export { sleep };

// The snapshot's list, network.mjs's words for a lost connection, which know Windows's own, and
// shortage.mjs's words for a process that ran out of memory (#249), which passes in seconds too.
export const isTransientFailure = (text) =>
  snapshotRetries(text) || isNetworkFailure(text) || saysNoMemory(text);

// gh and linked-project.mjs both print a failure on stderr. Stdout is left out because it carries the
// answer, and an answer that quotes "HTTP 502", such as a review body, must not be asked again.
// A child that Windows ended with no output has only its exit status, so that status is part of the
// text, in the form shortage.mjs's pattern reads ("exit 3221225773").
function failureText(reply) {
  const exited = typeof reply.status === "number" && reply.status !== 0 ? `exit ${reply.status}` : "";
  return [reply.stderr, reply.error?.message, exited].filter(Boolean).join("\n");
}

// Wraps a runner whose replies look like spawnSync's: { status, stdout, stderr }. Wrap only a runner that
// reads, because a write that failed half way must never run twice: a runner that also writes goes
// through retryingGhReads below. The last reply comes back as it is, so the caller's own error message
// still says what failed.
// Each try is one request GitHub charges (gh-tally.mjs), linked-project.mjs's one GraphQL read included.
export function retryingReads(run, { pauses = RETRY_PAUSES_MS, pause = sleep } = {}) {
  const once = (...call) => {
    countRequests({ charged: 1 });
    return run(...call);
  };
  return (...call) => {
    let reply = once(...call);
    for (const milliseconds of pauses) {
      if (reply.status === 0 || !isTransientFailure(failureText(reply))) {
        return reply;
      }
      pause(milliseconds);
      reply = once(...call);
    }
    return reply;
  };
}

// HTTP 502, 503 and 504 mean GitHub's own server failed, not the request: the token, the repository and
// its Project link were all fine. These are the statuses the retry above asks again on, so a read that
// still answers one has failed on every try. An HTTP 500 and every other failure are not counted here,
// and keep the caller's own message.
const SERVER_FAILURE = /\bHTTP (50[234])\b/u;

// The HTTP status of a failed reply when GitHub's server failed it, such as "504", or "" when it did not.
// It reads the same text as the retry, so a stdout that quotes "HTTP 502" is not counted. `reply` looks
// like spawnSync's, or is the error execFileSync throws, which carries the same stderr.
export function serverFailure(reply) {
  return SERVER_FAILURE.exec(failureText(reply))?.[1] ?? "";
}

// What a read that gave up on GitHub's server says: the HTTP status, the read, and gh's own line. It
// gives no advice about a token or a Project link, because neither caused the failure.
export function serverFailed(status, read, said) {
  return (
    `GitHub's server failed with HTTP ${status} while ${read}, on the first try and on every retry (${said}); ` +
    "the failure is GitHub's own, so the next run can try again"
  );
}

// What a read that gave up on a network failure says: a TLS handshake timeout, an unexpected EOF, a
// refused connection, or GitHub's own "Something went wrong while executing your query", on the first
// try and on every retry. GitHub never said whether the token can read the repository or the Project link
// is there, so the message gives no advice about either. The last of these answers, so it is listed with
// the network although GitHub did answer: it passes on its own the same way.
export function networkFailed(read, said) {
  return (
    `GitHub could not be reached while ${read}, on the first try and on every retry (${said}); ` +
    "the failure passes on its own, so the next run can try again"
  );
}

// What a read that gave up on a memory shortage says: the line that names it, quoted, and the read. It
// says nothing about the network, a token or a Project link, because none of them caused the failure.
export function shortageFailed(read, line) {
  return (
    `gh ran out of memory while ${read}, on the first try and on every retry (${line}); ` +
    "the shortage passes on its own, so the next run can try again"
  );
}

// What a read that failed on every try says when the failure is one the retry above asks again on, or ""
// when it is not. The retry and this message read one list (dod-guard's snapshot-retry.mjs), so a read
// that was retried never ends in advice about a token or a Project link that works. A 502, 503 or 504
// keeps serverFailed's message, a memory shortage gets shortageFailed's, and every other passing failure
// gets networkFailed's. `reply` looks like
// spawnSync's, or is the error execFileSync throws. `read` and `said` are for the message, as in
// serverFailed. `retried` is the list the read's own retry asks again on.
const outlasting = (retried) => (reply, read, said) => {
  const status = serverFailure(reply);
  if (status) {
    return serverFailed(status, read, said);
  }
  const text = failureText(reply);
  if (!retried(text)) {
    return "";
  }
  const line = shortageLine(text);
  return line ? shortageFailed(read, line) : networkFailed(read, said);
};

// For every read that goes through retryingReads: this module's list, which adds network.mjs's words.
export const outlastedRetries = outlasting(isTransientFailure);

// For the closure snapshot, which retries dod-guard's list alone (snapshot-retry.mjs) and not network.mjs's
// wider words. A failure outside that list was never asked again, so it is not reported as one that
// outlasted the retries.
export const outlastedSnapshotRetries = outlasting(snapshotRetries);

// The gh subcommands that only ever read, whatever group they belong to: `gh issue list`, `gh repo
// view`, `gh pr checks`. Every `gh search` reads too.
const READ_VERBS = new Set(["list", "view", "checks", "status", "diff"]);
const METHOD = /^(?:-X|--method)(?:=?(.+))?$/u;
// `gh api` sends POST as soon as it is given a field or a body.
// gh also takes a short flag with its value attached, as in -fbody=x.
const SENDS_BODY = /^(?:-[fF]|--field(?:=|$)|--raw-field(?:=|$)|--input(?:=|$))/u;

function methodOf(args) {
  for (const [index, arg] of args.entries()) {
    const match = METHOD.exec(arg);
    if (match) {
      return String(match[1] ?? args[index + 1] ?? "").toUpperCase();
    }
  }
  return "";
}

// A GraphQL call is a POST either way, so its query says whether it reads.
function graphqlReads(args) {
  const fieldFlag = /^(?:-f|-F|--field|--raw-field)$/u;
  const queries = args.filter(
    (arg, index) => index > 0 && fieldFlag.test(args[index - 1]) && arg.startsWith("query="),
  );
  return methodOf(args) === "" && queries.length === 1 && /^query=\s*query\b/u.test(queries[0]);
}

// Whether a gh call is known to change nothing on GitHub. A call this does not know counts as a write:
// the cost of the wrong answer there is one read that is not retried, never a write made twice.
export function isGhRead(args) {
  const [group, verb] = args;
  if (group !== "api") {
    return group === "search" || READ_VERBS.has(verb);
  }
  if (args.includes("graphql")) {
    return graphqlReads(args);
  }
  const method = methodOf(args);
  return method === "GET" || (method === "" && !args.some((arg) => SENDS_BODY.test(arg)));
}

// For a runner that both reads and writes, such as discoveries.mjs's runProcess: a gh call isGhRead
// knows as a read is retried like retryingReads' own, and every other call, each write and each
// command that is not gh, runs exactly once.
export function retryingGhReads(run, retry) {
  const read = retryingReads(run, retry);
  return (command, args, ...rest) => (command === "gh" && isGhRead(args) ? read : run)(command, args, ...rest);
}

const NOT_FOUND = /\bHTTP 404\b/u;

// Whether the error ghCalls threw says GitHub answered 404: the issue, comment or branch is not there.
// Only gh's stderr is read, because stdout may quote a comment that says "HTTP 404".
export function isNotFound(error) {
  return NOT_FOUND.test(String(error?.stderr ?? ""));
}

// gh as a function from its arguments to its stdout, for the scripts that read GitHub that way. A
// failed call throws `failure(args, said)`, with gh's stderr kept on the error. `spawn`, `pauses` and
// `pause` are the tests' seams.
export function ghCalls({ failure, options = {}, spawn = spawnSync, ...retry }) {
  const run = retryingGhReads(spawn, retry);
  return (args) => {
    const reply = run("gh", args, { encoding: "utf8", ...options });
    if (reply.status !== 0) {
      const said = String(reply.stderr || reply.stdout || reply.error?.message || `exit ${reply.status}`).trim();
      throw Object.assign(new Error(failure(args, said)), { stderr: String(reply.stderr ?? "") });
    }
    return reply.stdout;
  };
}
