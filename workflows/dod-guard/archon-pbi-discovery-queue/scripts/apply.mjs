// pbi-discovery-queue's apply node: carries out what the deciding session
// wrote. It checks every decision first, then files, tracks or drops each
// record, and writes each decision back into the comment its record came from.
import { existsSync } from "node:fs";
import process from "node:process";
import {
  discoveriesOf,
  editComment,
  listComments,
  parseRef,
  postComment,
  readComment,
  refMarker,
  refOf,
  renderComment,
  runProcess,
  unmarkIssue,
} from "../../archon-pbi/scripts/discoveries.mjs";
import {
  createIssue,
  ghJson,
  inBacklog,
  linkedProject,
  readIssueItem,
  replyLine,
} from "../../archon-shared/scripts/backlog.mjs";
import { openHousekeeping } from "./collect.mjs";
import { checkDecisions, HOUSEKEEPING, issueTextOf, sourcesOf, targetOf, text } from "./decisions.mjs";
import { appliedPath, decisionsPath, queuePath, readJson, writeJson } from "./run-files.mjs";

// An issue as the discoveries comment and the errors name it: bare in the
// product's repository, with its repository anywhere else.
const issueIn = (queue, target, issue) => (target === queue.repository ? `#${issue}` : `${target}#${issue}`);

function trackedProblems(run, { queue, decisions }) {
  return decisions
    .filter(({ outcome }) => outcome === "track")
    .flatMap(({ key, issue, repository }) => {
      const target = targetOf(queue, repository);
      try {
        const args = ["issue", "view", String(issue), "--repo", target, "--json", "state"];
        const { state } = ghJson(run, args, `reading ${issueIn(queue, target, issue)}`);
        return state === "OPEN" ? [] : [`${key} is tracked by ${issueIn(queue, target, issue)}, which is not open`];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}

// While a repository's combined housekeeping issue is open, a run adds its
// housekeeping records there (trackOne), so a filing would be a second one.
// checkDecisions has already allowed at most one such filing per repository.
function housekeepingProblems(run, { queue, decisions }) {
  return decisions
    .filter(({ outcome, kind }) => outcome === "file" && kind === "housekeeping")
    .flatMap(({ key, repository }) => {
      const target = targetOf(queue, repository);
      try {
        const [open] = openHousekeeping(run, target);
        return open === undefined
          ? []
          : [`${key} files a housekeeping issue while ${issueIn(queue, target, open)} is open as the combined one: track its records there with a comment that names each item`];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}

// Issues this token filed, read once per pass for the markers a filing that
// stopped half way left behind. ASSUMPTION: that filing is among the token's
// 200 newest issues, because it happened in the pass just before this one.
function filedEarlier(run, repository) {
  const args = ["issue", "list", "--repo", repository, "--author", "@me", "--state", "all", "--limit", "200"];
  return ghJson(run, [...args, "--json", "number,body"], `listing the issues this token filed in ${repository}`);
}

// `gh issue create --label` fails on a label the repository lacks.
function housekeepingLabel(run, repository) {
  const description = "The one issue pbi-discovery-queue adds housekeeping records to";
  const args = ["label", "create", HOUSEKEEPING, "--repo", repository, "--force", "--color", "C5DEF5", "--description", description];
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`creating the ${HOUSEKEEPING} label in ${repository} failed: ${replyLine(reply)}`);
  }
}

function fileOne(run, { repository, decision, issueText, earlier, project, scratch }) {
  const markers = decision.refs.map(refMarker);
  const found = earlier.find(({ body }) => markers.some((marker) => String(body).includes(marker)));
  if (found) {
    if (readIssueItem(run, { repository, issue: found.number, project }).item === null) {
      inBacklog(run, { repository, issue: found.number, project });
    }
    return found.number;
  }
  const { title, body } = issueText(decision);
  const labels = decision.kind === "housekeeping" ? [HOUSEKEEPING] : [];
  if (labels.length > 0) {
    housekeepingLabel(run, repository);
  }
  const number = createIssue(run, { repository, title, body, labels, scratch, what: `filing ${decision.key}` });
  inBacklog(run, { repository, issue: number, project });
  return number;
}

// New evidence goes to the open issue once: a comment that already carries
// one of the markers is left as it is. This is also how a record joins an open
// combined housekeeping issue, whatever its Status. ASSUMPTION: past Backlog
// that issue's spec is settled and refinement does not read it again, so a
// record added then reaches whoever builds or reviews it through the comment
// alone. The owner chose adding to the open issue over filing a second one.
function trackOne(run, { repository, decision, queue, runId, scratch }) {
  const comment = text(decision.comment);
  if (comment === "") {
    return;
  }
  const markers = decision.refs.map(refMarker);
  const posted = listComments(run, repository, decision.issue).some(({ body }) =>
    markers.some((marker) => String(body).includes(marker)),
  );
  if (posted) {
    return;
  }
  const from = `Found by ${sourcesOf(decision.refs, queue, repository)}; added by pbi-discovery-queue run \`${runId}\`.`;
  postComment(run, { repository, issue: decision.issue, body: [...markers, comment, "", from].join("\n"), scratch });
}

// Each decision goes into the comment its record came from, read again first
// so a decision an earlier attempt wrote stays. An issue left with no waiting
// record loses the label.
function writeBack(run, { repository, verdicts, scratch }) {
  const comments = new Map();
  for (const ref of verdicts.keys()) {
    const { issue, commentId } = parseRef(ref);
    comments.set(commentId, issue);
  }
  for (const [commentId, issue] of comments) {
    const found = discoveriesOf(readComment(run, repository, commentId));
    if (!found?.data) {
      throw new Error(`comment ${commentId} on #${issue} is no longer a discoveries record`);
    }
    const records = found.data.records.map((record, index) => ({
      ...record,
      decision: verdicts.get(refOf(issue, commentId, index)) ?? record.decision,
    }));
    editComment(run, { repository, commentId, body: renderComment({ ...found.data, records }), scratch });
  }
  for (const issue of new Set(comments.values())) {
    const found = listComments(run, repository, issue).map(discoveriesOf).filter(Boolean);
    const waiting = found.some(({ data }) => data === null || data.records.some(({ decision }) => decision === null));
    if (!waiting) {
      unmarkIssue(run, { repository, issue });
    }
  }
}

// Every check runs before the first write, then the issue and comment writes,
// then the decisions are written back. Each repository a filing goes to has
// its Project and earlier filings read before the first write too, so one
// with no linked Project stops the pass with nothing written. A decision
// written to another repository names it in its verdict.
export function applyDecisions(run, { repository, queue, decisions, runId, scratch }) {
  const issueText = issueTextOf(queue);
  const problems = checkDecisions(queue, decisions, issueText);
  if (problems.length === 0) {
    problems.push(...trackedProblems(run, { queue, decisions }), ...housekeepingProblems(run, { queue, decisions }));
  }
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const written = { filed: [], tracked: [], dropped: [] };
  const verdicts = new Map();
  const filedIn = [...new Set(decisions.filter(({ outcome }) => outcome === "file").map((decision) => targetOf(queue, decision.repository)))];
  const projects = new Map(filedIn.map((target) => [target, linkedProject(run, target)]));
  const earlier = new Map(filedIn.map((target) => [target, filedEarlier(run, target)]));
  for (const decision of decisions) {
    const target = targetOf(queue, decision.repository);
    let issue = null;
    if (decision.outcome === "file") {
      issue = fileOne(run, { repository: target, decision, issueText, earlier: earlier.get(target), project: projects.get(target), scratch });
    } else if (decision.outcome === "track") {
      trackOne(run, { repository: target, decision, queue, runId, scratch });
      issue = decision.issue;
    }
    const elsewhere = issue !== null && target !== queue.repository ? { repository: target } : {};
    if (decision.outcome === "drop") {
      written.dropped.push({ key: decision.key, reason: text(decision.reason) });
    } else {
      written[decision.outcome === "file" ? "filed" : "tracked"].push({ key: decision.key, issue, ...elsewhere });
    }
    const reason = text(decision.reason).replace(/\s+/gu, " ");
    const verdict = { outcome: decision.outcome, issue, ...elsewhere, reason, run: runId, sha: queue.base.sha };
    for (const ref of decision.refs) {
      verdicts.set(ref, verdict);
    }
  }
  writeBack(run, { repository, verdicts, scratch });
  return written;
}

export function applyCommand({ repository, dir }) {
  if (!existsSync(decisionsPath(dir))) {
    throw new Error("the deciding session wrote no decisions.json");
  }
  const queue = readJson(queuePath(dir));
  const { decisions, summary } = readJson(decisionsPath(dir));
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  const written = applyDecisions(runProcess, { repository, queue, decisions, runId, scratch: dir });
  const applied = { ...written, summary: text(summary) };
  writeJson(appliedPath(dir), applied);
  return JSON.stringify(applied);
}
