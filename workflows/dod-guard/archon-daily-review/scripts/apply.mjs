// daily-review's apply node: checks each action in decisions.json against the
// digest (decisions.mjs) and against live state just before its write, refuses
// one that is wrong or no longer holds, and makes the rest.
import { existsSync } from "node:fs";
import process from "node:process";
import { listComments, runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { archonJson, workflowRunAction } from "../../archon-shared/scripts/archon.mjs";
import { createIssue, ghJson, inBacklog, linkedProject, pbiIssue, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { bindingIds, installedOf, TRIGGERS } from "./bindings.mjs";
import { actionProblems, failedRunOf, shapeProblems, text } from "./decisions.mjs";
import { itemState, TRUSTED } from "./issues.mjs";
import { worktreeState } from "./run-entries.mjs";
import { files, readJson, writeJson } from "./run-files.mjs";
import { isTransient } from "./transient.mjs";
import { isWorkflowRecord } from "./workflow-record.mjs";

const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");
const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

// Why the condition the unpark rests on does not hold now, or null.
function unmet(run, when, comments, parkComment, digest) {
  if (when.type === "transient") {
    const { error, startedAt } = failedRunOf(digest, when.run);
    const parkedAt = comments.find(({ id }) => id === parkComment)?.created_at ?? "";
    if (!(Date.parse(parkedAt) >= Date.parse(startedAt))) return `the park came before run ${when.run}, so that run did not cause it`;
    return isTransient(error)
      ? null
      : `run ${when.run} did not fail for a provider or network reason`;
  }
  if (when.type === "merged" || when.type === "closed") {
    const endpoint = when.type === "merged" ? "pulls" : "issues";
    const reply = run("gh", ["api", `repos/${when.repository}/${endpoint}/${when.number}`]);
    if (reply.status !== 0) return `${when.repository}#${when.number} could not be read: ${replyLine(reply)}`;
    const item = JSON.parse(reply.stdout);
    if (when.type === "merged") return item.merged === true ? null : `${when.repository}#${when.number} is not merged`;
    return item.state === "closed" ? null : `${when.repository}#${when.number} is still open`;
  }
  const parked = comments.find(({ id }) => id === parkComment);
  const reply = comments.find(({ id }) => id === when.comment);
  if (!reply) return `comment ${when.comment} is not on the issue`;
  if (!TRUSTED.has(reply.author_association)) return `comment ${when.comment} is not by someone with write access`;
  if (!(reply.created_at > parked.created_at)) return `comment ${when.comment} came before the park`;
  if (isWorkflowRecord(reply.body)) return `comment ${when.comment} is a workflow record, not an answer`;
  return null;
}

function unparkOne({ run, park, digest, action }) {
  const comments = listComments(run, action.repository, action.issue);
  const parks = parkedRecords(comments);
  if (!parks.some(({ commentId }) => commentId === action.comment)) {
    return { refused: "that park is gone, so the issue is already released from it" };
  }
  // park.mjs's unpark deletes every park on the issue.
  if (parks.length > 1) return { refused: `the issue has ${parks.length} parks, and unparking would delete them all` };
  const reason = unmet(run, action.when, comments, action.comment, digest);
  if (reason) return { refused: reason };
  const result = park({ action: "unpark", repository: action.repository, issue: action.issue });
  if (!result.ok) throw new Error(result.problem);
  return { done: { reason: text(action.reason) }, wrote: true };
}

// Whether the reason the digest gave for the run being stale still holds. A
// later completed run stays completed; the rest can change in a day.
const STILL_STALE = {
  superseded: () => true,
  "issue-closed": ({ run, entry }) => itemState(run, entry.project, entry.issue).state === "closed",
  "binding-removed": ({ entry, triggersDir }) => !bindingIds(triggersDir).includes(entry.binding),
  "workflow-removed": ({ run, entry }) => !installedOf(run).includes(entry.workflow),
};

function abandonOne({ run, git, digest, action, triggersDir }) {
  const entry = digest.open.find(({ id }) => id === action.run);
  if (!entry.stale) return { refused: "nothing shows the run's work is done or dropped, so it may be the run to resume" };
  if (!STILL_STALE[entry.stale.kind]({ run, entry, triggersDir })) {
    return { refused: `the digest said ${entry.stale.reason}, and that no longer holds` };
  }
  const live = archonJson(run, ["workflow", "get", action.run, "--json"]);
  if (live.status !== "failed") return { refused: `the run is ${live.status} now` };
  const worktree = worktreeState(git, live.working_path);
  if (worktree.keep) return { refused: `its worktree must stay: ${worktree.keep}` };
  // Archon's abandon removes a run's worktree, uncommitted changes and all
  // (the branch stays), but only when the run's metadata proves Archon made
  // it (owned_worktree). Without that proof it keeps the folder and only
  // marks the run cancelled, so a main checkout is safe only without it.
  if (live.metadata?.owned_worktree && worktree.kind === "checkout") {
    return { refused: "Archon would remove the worktree it made for this run, and the run points at a main checkout" };
  }
  // What Archon removed and warned about goes into the report, so every
  // folder a review deleted is on record.
  const reply = archonJson(run, workflowRunAction(run, "abandon", action.run, "--json"));
  const result = Array.isArray(reply.runs) ? reply.runs.find(({ runId }) => runId === action.run) : reply;
  if (!result) throw new Error(`Archon did not confirm abandonment of ${action.run}`);
  const done = { workflow: entry.workflow, stale: entry.stale.reason, reason: text(action.reason) };
  if (Array.isArray(result.releasedWorktrees)) done.removed = result.releasedWorktrees;
  if (Array.isArray(result.cleanupWarnings)) done.warnings = result.cleanupWarnings;
  return { done, wrote: true };
}

const markerOf = (key) => `<!-- daily-review ${key} -->`;

export function issueTextOf(action, runId) {
  const questions = (action.questions ?? []).map((question) => `- ${text(question)}`);
  const lines = [
    `# ${text(action.title)}`,
    markerOf(action.key),
    "## Idea",
    "",
    text(action.idea),
    "",
    "## Context",
    "",
    text(action.context),
    "",
    `Found by the daily-review run \`${runId}\`.`,
    ...(questions.length > 0 ? ["", "## Open questions", "", ...questions] : []),
  ];
  return pbiIssue(lines.join("\n"));
}

// A Backlog issue on the repository's linked Project.
export function fileBacklogIssue(run, { repository, title, body, scratch, what }) {
  const project = linkedProject(run, repository);
  const number = createIssue(run, { repository, title, body, scratch, what });
  inBacklog(run, { repository, issue: number, project });
  return number;
}

function fileOne({ run, file, action, runId, scratch, filed }) {
  if (!filed.has(action.repository)) {
    const args = ["issue", "list", "--repo", action.repository, "--author", "@me", "--state", "all", "--limit", "200", "--json", "number,body,state"];
    filed.set(action.repository, ghJson(run, args, `listing the issues filed on ${action.repository}`));
  }
  const earlier = filed.get(action.repository).find(({ body }) => String(body).includes(markerOf(action.key)));
  if (earlier) return { done: { issue: earlier.number, existing: true }, wrote: false };
  const { title, body, problem } = issueTextOf(action, runId);
  if (problem) return { refused: problem };
  const issue = file(run, { repository: action.repository, title, body, scratch, what: `filing ${action.key}` });
  return { done: { issue, title }, wrote: true };
}

const APPLY = { unpark: unparkOne, abandon: abandonOne, file: fileOne };

const LABELS = {
  unpark: ({ repository, issue }) => ({ kind: "unpark", repository, issue }),
  abandon: ({ run }) => ({ kind: "abandon", run }),
  file: ({ repository, key }) => ({ kind: "file", repository, key }),
};
const labelOf = (action) =>
  LABELS[action?.kind]?.(action) ?? { kind: action?.kind ?? null };

// One decision's outcome: refused with a reason, failed with an error, or
// done. A file decision claims its key only once it passes the digest's
// checks, so a wrong one never costs a later sound one with the same key.
function decide(context, action) {
  const { digest, keys } = context;
  const wrong = actionProblems(action, digest, keys);
  if (wrong.length > 0) return { refused: wrong.join("; ") };
  if (action.kind === "file") keys.add(action.key);
  if (context.writes >= digest.limit) {
    return { refused: `over this run's limit of ${digest.limit} writes` };
  }
  try {
    return APPLY[action.kind]({ ...context, action });
  } catch (error) {
    return { failed: error.message };
  }
}

// Each action is checked against the digest, then against live state just
// before its own write. One that fails either check is refused and the rest
// go on; one whose write fails is listed under failed. At most digest.limit
// writes happen.
export function applyDecisions({
  run,
  git,
  park = parkIssue,
  file = fileBacklogIssue,
  triggersDir = TRIGGERS,
  digest,
  decisions,
  runId,
  scratch,
}) {
  const problems = shapeProblems(digest, decisions);
  if (problems.length > 0) {
    throw new Error(`nothing was written: ${problems.join("; ")}`);
  }
  const result = { applied: [], refused: [], failed: [] };
  const context = { run, git, park, file, triggersDir, digest, runId, scratch };
  Object.assign(context, { filed: new Map(), keys: new Set(), writes: 0 });
  for (const action of decisions.actions) {
    const label = labelOf(action);
    const outcome = decide(context, action);
    if (outcome.failed !== undefined) {
      result.failed.push({ ...label, error: outcome.failed });
      continue;
    }
    if (outcome.refused) {
      result.refused.push({ ...label, reason: outcome.refused });
      continue;
    }
    result.applied.push({ ...label, ...outcome.done });
    context.writes += outcome.wrote ? 1 : 0;
  }
  return result;
}

export function applyCommand({ dir }) {
  if (!existsSync(files.decisions(dir))) {
    throw new Error("the review session wrote no decisions.json");
  }
  const digest = readJson(files.digest(dir));
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  let result;
  try {
    result = applyDecisions({ run: runProcess, git: runGit, digest, decisions: readJson(files.decisions(dir)), runId, scratch: dir });
  } catch (error) {
    writeJson(files.applied(dir), { applied: [], refused: [], failed: [], problem: error.message });
    throw error;
  }
  const summary = `${result.applied.length} applied, ${result.refused.length} refused, ${result.failed.length} failed`;
  const applied = { ...result, summary };
  writeJson(files.applied(dir), applied);
  return { out: JSON.stringify(applied), code: result.failed.length > 0 ? 1 : 0 };
}
