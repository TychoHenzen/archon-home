// Asking the repository owner. A queue that cannot move an issue on its own
// parks it with a question and starts a pbi-ask run, whose wait node holds the
// question in Archon's attention queue. The question waits in a run of its
// own because a paused queue run would still hold its queue (queue.mjs
// busyWith), and every other issue would wait behind it.
//
// The answer comes back as an issue comment with a marker. The next step's
// route hands a pending answer to its stage as the step's note, and settle
// marks it used once that step is recorded, so no later step follows it again.

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import process from "node:process";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const PENDING = "<!-- pbi-answer state=pending -->";
const USED = "<!-- pbi-answer state=used -->";
const ASKED = "**The workflow asked:**";
const ANSWERED = "**The owner answered:**";
const LIVE = new Set(["running", "pending", "paused"]);

const CLOSING = "Reply once that is done, or say how the workflow should go on instead.";

// What the owner is asked when the workflow's code knows what stopped and what
// would let it go on, and no session wrote a question: a run that ended still
// holding its root, or a refinement quick-pbi could not finish. Each part is
// its own paragraph, so Archon shows it as three short blocks.
export function ownerQuestion({ blocked, unblocks_when: unblocksWhen }) {
  const stopped = oneLine(blocked, "The workflow stopped on this issue without saying why.");
  const unblock = oneLine(unblocksWhen);
  const parts = [stopped, unblock ? `What would let it go on: ${unblock}` : "", CLOSING];
  return parts.filter(Boolean).join("\n\n");
}

// The park that holds the issue while its question waits in Archon.
export function waitingPark(question) {
  return {
    blocked: `The workflow is waiting for your answer to this question: ${oneLine(question)}`,
    unblocks_when:
      "Someone answers the question in Archon (run `archon workflow attention`, or open the Archon web console). " +
      "The answer is posted on this issue, this comment is deleted for you, and the queue picks the issue up again. " +
      "Deleting this comment by hand releases the issue without an answer.",
  };
}

// The park when Archon would not take the question: the issue itself asks it.
export function unaskedPark(question) {
  return {
    blocked: oneLine(question),
    unblocks_when:
      "Someone answers the question in a comment on this issue, then deletes this comment, " +
      "and the queue picks the issue up again.",
  };
}

export function answerBody(question, answer) {
  const text = String(answer ?? "").trim() || "(no answer: the owner released the issue without one)";
  return `## Answer from the owner\n\n${ASKED} ${oneLine(question)}\n\n${ANSWERED} ${text}\n\n${PENDING}\n`;
}

function between(body, start, end) {
  const from = body.indexOf(start);
  const to = body.indexOf(end, from + start.length);
  return from === -1 || to === -1 ? "" : body.slice(from + start.length, to);
}

// The newest answer `login` posted that no step has followed yet, as the note
// its stage reads. `comments` is the issue's comment list, oldest first.
export function pendingAnswer(comments, login) {
  const last = comments.filter((comment) => comment.login === login && comment.body.includes(PENDING)).at(-1);
  if (!last) {
    return null;
  }
  const asked = oneLine(between(last.body, ASKED, ANSWERED));
  const answered = oneLine(between(last.body, ANSWERED, PENDING));
  return { id: last.id, note: `The workflow asked the owner: ${asked} The owner answered: ${answered}` };
}

export const usedBody = (body) => body.replace(PENDING, USED);

function gh(args, input) {
  const result = spawnSync("gh", args, { encoding: "utf8", input });
  if (result.status !== 0) {
    throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

export function readAnswer(repository, issue) {
  const login = gh(["api", "user", "--jq", ".login"]).trim();
  const comments = gh([
    "api",
    "--paginate",
    `repos/${repository}/issues/${issue}/comments?per_page=100`,
    "--jq",
    ".[] | {id, body, login: .user.login}",
  ])
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
  return pendingAnswer(comments, login);
}

export function markUsed(repository, id) {
  const { body } = JSON.parse(gh(["api", `repos/${repository}/issues/comments/${id}`]));
  gh(["api", "--method", "PATCH", `repos/${repository}/issues/comments/${id}`, "-f", `body=${usedBody(body)}`]);
}

export function postAnswer(repository, issue, question, answer) {
  gh(["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${answerBody(question, answer)}`]);
}

// Archon resolves a run's project from its folder. A queue run works in a
// worktree that a later cleanup removes, and the question may wait for days,
// so pbi-ask starts in the checkout the worktree belongs to.
export function mainCheckout(cwd) {
  const result = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${cwd} is not inside a git checkout: ${result.stderr.trim()}`);
  }
  return dirname(result.stdout.trim());
}

// ASSUMPTION: the variables Archon sets for this run (its inputs, artifacts
// folder and id, loop state) must not reach the run it starts, which gets its own.
const RUN_VARS = new Set(["ARTIFACTS_DIR", "WORKFLOW_ID"]);
const ownVariable = ([key]) => !key.startsWith("INPUTS_") && !key.startsWith("LOOP_") && !RUN_VARS.has(key);

function launch({ repository, issue, question, folder }) {
  const args = ["workflow", "run", "pbi-ask", "--detach"];
  const inputs = [`repository=${repository}`, `issue=${issue}`, `question=${question}`];
  const env = Object.fromEntries(Object.entries(process.env).filter(ownVariable));
  const result = spawnSync("archon", [...args, ...inputs.flatMap((input) => ["--input", input])], {
    cwd: folder,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`archon would not start pbi-ask: ${(result.stderr || result.stdout).trim()}`);
  }
}

function statusRuns(folder) {
  const result = spawnSync("archon", ["workflow", "status", "--json"], { cwd: folder, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`archon workflow status failed: ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout).runs ?? [];
}

const DEPS = { park: parkIssue, main: mainCheckout, runs: statusRuns, launch };

// The open pbi-ask run that already asks about this issue, if any.
function asking(runs, repository, issue) {
  return runs.some(
    ({ workflow_name: name, status, metadata }) =>
      name === "pbi-ask" &&
      LIVE.has(status) &&
      metadata?.inputs?.repository === repository &&
      metadata?.inputs?.issue === String(issue),
  );
}

// Puts the question to the owner and parks the issue until the answer comes
// back. When Archon will not take the question, the park asks it on the issue
// instead, and the reason is the problem in the report.
export function askOwner({ repository, issue, question, cwd }, deps = DEPS) {
  const text = String(question ?? "").trim();
  let problem = "";
  let reason = waitingPark(text);
  try {
    const folder = deps.main(cwd);
    if (!asking(deps.runs(folder), repository, issue)) {
      deps.launch({ repository, issue, question: text, folder });
    }
  } catch (error) {
    problem = `the question went on the issue instead of to Archon: ${oneLine(error.message)}`;
    reason = unaskedPark(text);
  }
  const parked = deps.park({ action: "park", repository, issue, blocked: reason.blocked, unblocksWhen: reason.unblocks_when });
  const problems = [problem, parked.problem ?? ""].filter(Boolean).join("; ");
  return { asked: problem === "", parked: parked.ok, problem: problems };
}
