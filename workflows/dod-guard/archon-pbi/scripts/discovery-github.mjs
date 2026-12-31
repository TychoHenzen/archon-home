import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ghJson, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { retryingGhReads } from "../../archon-shared/scripts/gh-read.mjs";

export const LABEL = "pbi-discoveries";

// --- GitHub ---

// A root's comment list or an author's issue list can pass Node's 1 MiB default.
// The scripts hand this one runner to their reads and their writes alike, so
// it asks again only a gh call gh-read.mjs knows as a read, after a failure
// that passes on its own. A write, and any command that is not gh, runs once.
// `maxBuffer` caps a command's output, 64 MiB unless a script reads more.
// `spawn`, `pauses` and `pause` are the tests' seams.
export function processRunner({
  spawn = spawnSync,
  maxBuffer = 64 * 1024 * 1024,
  ...retry
} = {}) {
  const once = (command, args, options = {}) =>
    spawn(command, args, { encoding: "utf8", windowsHide: true, maxBuffer, ...options });
  const retrying = retryingGhReads(once, retry);
  return (command, args, options = {}) =>
    options.timeout === undefined ? retrying(command, args) : once(command, args, options);
}

export const runProcess = processRunner();

export function listComments(run, repository, issue) {
  const endpoint = `repos/${repository}/issues/${issue}/comments?per_page=100`;
  const pages = ghJson(run, ["api", "--paginate", "--slurp", endpoint], `reading #${issue}'s comments`);
  return pages.flat();
}

export function readComment(run, repository, commentId) {
  return ghJson(run, ["api", `repos/${repository}/issues/comments/${commentId}`], `reading comment ${commentId}`);
}

// The body goes in a file, because a long comment passed as an argument
// passes Windows' command-line limit.
function sendBody(run, { method, endpoint, body, scratch, what }) {
  const file = join(scratch, "comment-body.json");
  writeFileSync(file, JSON.stringify({ body }));
  return ghJson(run, ["api", "-X", method, endpoint, "--input", file], what);
}

export function postComment(run, { repository, issue, body, scratch }) {
  const endpoint = `repos/${repository}/issues/${issue}/comments`;
  return sendBody(run, { method: "POST", endpoint, body, scratch, what: `commenting on #${issue}` });
}

export function editComment(run, { repository, commentId, body, scratch }) {
  const endpoint = `repos/${repository}/issues/comments/${commentId}`;
  return sendBody(run, { method: "PATCH", endpoint, body, scratch, what: `editing comment ${commentId}` });
}

function labelCall(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
}

export function markIssue(run, { repository, issue }) {
  const create = ["label", "create", LABEL, "--repo", repository, "--force", "--color", "5319E7"];
  const described = [...create, "--description", "A pbi queue run found something outside this PBI"];
  labelCall(run, described, `creating the ${LABEL} label`);
  labelCall(run, ["issue", "edit", String(issue), "--repo", repository, "--add-label", LABEL], `labelling #${issue}`);
}

export function unmarkIssue(run, { repository, issue }) {
  const args = ["issue", "edit", String(issue), "--repo", repository, "--remove-label", LABEL];
  labelCall(run, args, `removing the ${LABEL} label from #${issue}`);
}

