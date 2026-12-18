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
import { checkDecisions, HOUSEKEEPING, targetOf, text } from "./decisions.mjs";
import { combinedIssues, movedFrom, trackedBody } from "./housekeeping.mjs";
import { issueTextOf, sourcesOf } from "./issue-text.mjs";
import { appliedPath, decisionsPath, queuePath, readJson, writeJson } from "./run-files.mjs";

// An issue as the discoveries comment and the errors name it: bare in the
// product's repository, with its repository anywhere else.
const issueIn = (queue, target, issue) => (target === queue.repository ? `#${issue}` : `${target}#${issue}`);

// A record is tracked on an open issue. A combined housekeeping issue that was
// split or replaced is open but not built, so a comment there is never read
// (housekeeping.mjs): the record is filed in a new combined issue instead.
function trackedProblems(run, { queue, decisions, combined }) {
  return decisions
    .filter(({ outcome }) => outcome === "track")
    .flatMap(({ key, issue, repository }) => {
      const target = targetOf(queue, repository);
      const name = issueIn(queue, target, issue);
      try {
        const args = ["issue", "view", String(issue), "--repo", target, "--json", "state,labels"];
        const { state, labels = [] } = ghJson(run, args, `reading ${name}`);
        if (state !== "OPEN") {
          return [`${key} is tracked by ${name}, which is not open`];
        }
        const combinedHere = labels.some(({ name: label }) => label === HOUSEKEEPING);
        const held = combinedHere && combined(target).held.some(({ number }) => number === issue);
        const why = "a combined housekeeping issue that was split or replaced, so no queue builds a comment there";
        return held ? [`${key} is tracked by ${name}, ${why}: file a new combined issue for it`] : [];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}

// While a repository's combined housekeeping issue is open and built, a run
// adds its housekeeping records there (trackOne), so a filing would be a
// second one. One that was split or replaced takes no record, so a filing is
// the only place for them. checkDecisions has already allowed at most one such
// filing per repository.
function housekeepingProblems({ queue, decisions, combined }) {
  return decisions
    .filter(({ outcome, kind }) => outcome === "file" && kind === "housekeeping")
    .flatMap(({ key, repository }) => {
      const target = targetOf(queue, repository);
      try {
        const [open] = combined(target).open;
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

// The issue an earlier pass filed for this decision, put back on the board if
// it fell off, and the refs it holds; null when there is none.
function filedBefore(run, { repository, decision, earlier, project }) {
  const markers = decision.refs.map(refMarker);
  const found = earlier.find(({ body }) => markers.some((marker) => String(body).includes(marker)));
  if (!found) {
    return null;
  }
  if (readIssueItem(run, { repository, issue: found.number, project }).item === null) {
    inBacklog(run, { repository, issue: found.number, project });
  }
  const named = (ref) => String(found.body).includes(refMarker(ref));
  return { issue: found.number, refs: decision.kind === "housekeeping" ? decision.refs.filter(named) : decision.refs };
}

// A comment with the records' markers on an open issue, once: one that already
// carries one of the markers is left as it is.
function commentOnce(run, { repository, issue, markers, comment, from, scratch }) {
  const posted = listComments(run, repository, issue).some(({ body }) =>
    markers.some((marker) => String(body).includes(marker)),
  );
  if (!posted) {
    postComment(run, { repository, issue, body: trackedBody({ markers, comment, from }), scratch });
  }
}

// The corrections that did not fit the new combined issue's body go on it as
// comments, like any record added to an open combined issue. No later run
// moves them: once this issue is open and built, runs track records on it.
function commentLeft(run, { repository, issue, left, runId, scratch }) {
  for (const { refs, text: line, from } of left) {
    const markers = refs.map(refMarker);
    commentOnce(run, { repository, issue, markers, comment: `- ${line}`, from: movedFrom(from, runId), scratch });
  }
}

// Files the decision's issue, or finds the one an earlier pass filed, and
// returns its number with the refs it holds. A player issue over its size limit
// is not filed: it returns no issue and no refs, with `tooLong` naming its
// title, length and limit, and its records wait for the next run. A combined housekeeping issue
// holds only the items that fit (issueTextOf), so those are the refs it
// decides; the others wait for the next run. `carried` are the corrections to
// move into it from a split combined issue. Those that do not fit its body are
// commented on it. An issue filed earlier already lists the ones that fit, so
// every correction still carried is one that did not.
function fileOne(run, given) {
  const { repository, decision, issueText, carried, project, scratch, runId } = given;
  const before = filedBefore(run, given);
  if (before) {
    commentLeft(run, { repository, issue: before.issue, left: carried, runId, scratch });
    return before;
  }
  const { title, body, refs, over, tooLong } = issueText(decision, carried);
  if (tooLong) {
    return { issue: null, refs, tooLong: { ...tooLong, title } };
  }
  const labels = decision.kind === "housekeeping" ? [HOUSEKEEPING] : [];
  if (labels.length > 0) {
    housekeepingLabel(run, repository);
  }
  const number = createIssue(run, { repository, title, body, labels, scratch, what: `filing ${decision.key}` });
  inBacklog(run, { repository, issue: number, project });
  commentLeft(run, { repository, issue: number, left: over, runId, scratch });
  return { issue: number, refs };
}

// New evidence goes to the open issue once. This is also how a record joins an
// open combined housekeeping issue that is still built, whatever its Status.
// ASSUMPTION: past Backlog that issue's spec is settled and refinement does not
// read it again, so a record added then reaches whoever builds or reviews it
// through the comment alone. The owner chose adding to the open issue over
// filing a second one.
function trackOne(run, { repository, decision, queue, runId, scratch }) {
  const comment = text(decision.comment);
  if (comment !== "") {
    const sources = sourcesOf(decision.refs, queue, repository);
    const from = `Found by ${sources}; added by pbi-discovery-queue run \`${runId}\`.`;
    const markers = decision.refs.map(refMarker);
    commentOnce(run, { repository, issue: decision.issue, markers, comment, from, scratch });
  }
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

// What the report says of a decision that was carried out: a drop with its
// reason, or a filing or tracking with its issue and the records left waiting.
function record(written, decision, { issue, decided, elsewhere }) {
  if (decision.outcome === "drop") {
    written.dropped.push({ key: decision.key, reason: text(decision.reason) });
    return;
  }
  const waiting = decision.refs.filter((ref) => !decided.includes(ref));
  const left = waiting.length > 0 ? { waiting } : {};
  const list = decision.outcome === "file" ? "filed" : "tracked";
  written[list].push({ key: decision.key, issue, ...elsewhere, ...left });
}

// A write-up that was not filed for its length: the report names it by its
// title, with its length and the limit, and says its records wait.
function tooLongEntry({ key, refs }, { title, length, limit }) {
  const reason = `the issue text is ${length} characters, over the ${limit} a filed issue may take; its records wait for the next run to write it again`;
  return { key, title, length, limit, waiting: refs, reason };
}

// Every check runs before the first write, then the issue and comment writes,
// then the decisions are written back. Each repository a filing goes to has
// its Project and earlier filings read before the first write too, so one
// with no linked Project stops the pass with nothing written. A decision
// written to another repository names it in its verdict. A housekeeping filing
// that leaves records out for want of room names them under `waiting`, and
// they stay undecided in their comments. A player filing over its size limit
// is listed under `tooLong` instead of `filed`, and its records stay undecided.
export function applyDecisions(run, { repository, queue, decisions, runId, scratch }) {
  const issueText = issueTextOf(queue);
  const problems = checkDecisions(queue, decisions, issueText);
  // Each repository's combined housekeeping issues, read once.
  const reads = new Map();
  const combined = (target) => {
    if (!reads.has(target)) {
      reads.set(target, combinedIssues(run, target));
    }
    return reads.get(target);
  };
  if (problems.length === 0) {
    const read = { queue, decisions, combined };
    problems.push(...trackedProblems(run, read), ...housekeepingProblems(read));
  }
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const written = { filed: [], tracked: [], dropped: [] };
  const long = [];
  const verdicts = new Map();
  const filedIn = [...new Set(decisions.filter(({ outcome }) => outcome === "file").map((decision) => targetOf(queue, decision.repository)))];
  const projects = new Map(filedIn.map((target) => [target, linkedProject(run, target)]));
  const earlier = new Map(filedIn.map((target) => [target, filedEarlier(run, target)]));
  // The corrections left on a split combined issue move into the combined
  // issue this run files, unless an issue this token filed already has them.
  const carriedTo = (target, decision) => {
    if (decision.kind !== "housekeeping") {
      return [];
    }
    const named = (body, refs) => refs.some((ref) => String(body).includes(refMarker(ref)));
    const listed = (refs) => earlier.get(target).some(({ body }) => named(body, refs));
    return combined(target)
      .held.flatMap(({ moved }) => moved)
      .filter(({ refs }) => !listed(refs));
  };
  for (const decision of decisions) {
    const target = targetOf(queue, decision.repository);
    let issue = null;
    let decided = decision.refs;
    let tooLong;
    if (decision.outcome === "file") {
      const carried = carriedTo(target, decision);
      const given = { repository: target, decision, issueText, carried, earlier: earlier.get(target) };
      ({ issue, refs: decided, tooLong } = fileOne(run, { ...given, project: projects.get(target), scratch, runId }));
    } else if (decision.outcome === "track") {
      trackOne(run, { repository: target, decision, queue, runId, scratch });
      issue = decision.issue;
    }
    const elsewhere = issue !== null && target !== queue.repository ? { repository: target } : {};
    if (tooLong) {
      long.push(tooLongEntry(decision, tooLong));
    } else {
      record(written, decision, { issue, decided, elsewhere });
    }
    const reason = text(decision.reason).replace(/\s+/gu, " ");
    const verdict = { outcome: decision.outcome, issue, ...elsewhere, reason, run: runId, sha: queue.base.sha };
    for (const ref of decided) {
      verdicts.set(ref, verdict);
    }
  }
  writeBack(run, { repository, verdicts, scratch });
  return long.length > 0 ? { ...written, tooLong: long } : written;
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
