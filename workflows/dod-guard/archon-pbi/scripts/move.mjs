// Moving a root whose whole fix lives in another of the owner's
// repositories. On 2026-11-26 the owner ruled that such an issue is never a
// question: the workflow files it in the repository that owns the fix, with a
// link back, and closes the root here as not planned and Done. Before that,
// fourteen CardCleaner issues each waited in the owner's attention queue on
// the same "move it to dod-guard?" question, and nothing in the workflow
// could act on the answer. A script does the move, not a session, so it goes
// the same way every time.
//
// Every GitHub call goes through `run(command, args)`, which returns
// { status, stdout, stderr }, so the tests drive the whole move offline.

import { createIssue, ghJson, inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { listComments } from "./discoveries.mjs";
import { oneLine } from "./route.mjs";

const MARKER = /<!-- pbi-moved to=([\w.-]+\/[\w.-]+)#(\d+) -->/u;
const REPOSITORY = /^([\w.-]+)\/([\w.-]+)$/u;

// GitHub refuses a longer issue body.
const BODY_LIMIT = 65_536;
const CUT = "\n\n(The rest of the original issue is cut here: it was over GitHub's size limit.)";

// Where a move files the root, or why it may not: `to` must be another
// repository under the root's own owner, written `owner/name`.
export function moveTarget(repository, movesTo) {
  const to = String(movesTo ?? "").trim();
  const match = REPOSITORY.exec(to);
  if (!match) {
    return { problem: `the resolver chose to move the issue but named no repository ("${oneLine(movesTo)}")` };
  }
  if (to.toLowerCase() === repository.toLowerCase()) {
    return { problem: `the resolver chose to move the issue to ${to}, the repository it is already in` };
  }
  const owner = repository.split("/")[0];
  if (match[1].toLowerCase() !== owner.toLowerCase()) {
    return { problem: `the resolver chose to move the issue to ${to}, which ${owner} does not own` };
  }
  return { to };
}

// Whether `to` takes new issues. A fork or an archived repository often does not.
export function takesIssues(run, to) {
  const repo = ghJson(run, ["api", `repos/${to}`], `reading ${to}`);
  return repo.has_issues === true && repo.archived !== true;
}

// ASSUMPTION: the reason for a move is a sentence or two; the deciding session
// writes it, so it is clipped to one short line in both texts that carry it.
const REASON_SHOWN = 500;

function reasonLine(reason) {
  const text = oneLine(reason);
  return text.length > REASON_SHOWN ? `${text.slice(0, REASON_SHOWN - 3)}...` : text;
}

// The moved issue's body: where it came from and why, then the original. The
// original is the issue's own text, so it is copied whole up to GitHub's limit.
export function movedBody({ repository, issue, url, body, reason }) {
  const lead = [`Source: ${repository}#${issue} (${url})`, "", `Moved here by the ${repository} workflow: ${reasonLine(reason)}`].join(
    "\n",
  );
  const original = String(body ?? "").trim();
  const whole = original ? `${lead}\n\n---\n\n${original}` : lead;
  return whole.length <= BODY_LIMIT ? whole : `${whole.slice(0, BODY_LIMIT - CUT.length)}${CUT}`;
}

// The comment the root keeps. Its marker lets a move that stopped halfway
// finish without filing a second issue.
export function movedNote({ to, number, reason }) {
  return [
    `## Moved to ${to}#${number}`,
    `Every file this fix changes is in ${to}, so no pull request in this repository can deliver it. ` +
      `The workflow filed it there as ${to}#${number} and closed this issue as not planned.`,
    `Why: ${reasonLine(reason)}`,
    `<!-- pbi-moved to=${to}#${number} -->`,
  ].join("\n\n");
}

// Where an earlier move filed the root, from its newest marker, or null.
export function movedTo(bodies) {
  const found = bodies.map((body) => MARKER.exec(String(body ?? ""))).filter(Boolean).at(-1);
  return found ? { to: found[1], number: Number(found[2]) } : null;
}

function call(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
}

// A Project write that fails leaves the move standing: the issue is filed and
// closed either way, and the problem says what a person should finish.
function setProjectStatus(run, { repository, issue, name }) {
  try {
    inStatus(run, { repository, issue, project: linkedProject(run, repository), name });
    return "";
  } catch (error) {
    return `${repository}#${issue} was not set to ${name} on its Project: ${oneLine(error.message)}`;
  }
}

// Files the root in `to`, notes the move on the root, puts the new issue in
// Backlog, closes the root as not planned and sets it Done. `scratch` holds
// the body file. Returns where it was filed and the problems that did not
// stop the move; throws when the issue could not be filed or closed.
export function moveIssue(run, { repository, issue, to, reason, scratch }) {
  const source = ghJson(run, ["api", `repos/${repository}/issues/${issue}`], `reading #${issue}`);
  const earlier = movedTo(listComments(run, repository, issue).map((comment) => comment.body));
  const problems = [];
  let filed = earlier;
  if (filed === null) {
    const body = movedBody({ repository, issue, url: source.html_url, body: source.body, reason });
    const number = createIssue(run, { repository: to, title: source.title, body, scratch, what: `filing #${issue} in ${to}` });
    filed = { to, number };
    const note = movedNote({ to, number, reason });
    call(run, ["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${note}`], `noting the move on #${issue}`);
    problems.push(setProjectStatus(run, { repository: to, issue: number, name: "Backlog" }));
  }
  if (source.state !== "closed") {
    const close = ["api", "--method", "PATCH", `repos/${repository}/issues/${issue}`, "-f", "state=closed", "-f", "state_reason=not_planned"];
    call(run, close, `closing #${issue}`);
  }
  problems.push(setProjectStatus(run, { repository, issue, name: "Done" }));
  return { filed: `${filed.to}#${filed.number}`, problems: problems.filter(Boolean) };
}
