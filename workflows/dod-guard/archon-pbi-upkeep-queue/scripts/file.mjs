// pbi-upkeep-queue's file node: files the alerts that collect planned as
// Backlog issues, comments on the open issues that track them, and repairs the
// markers a pass that stopped left only in an issue's body.
import process from "node:process";
import { postComment, runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import {
  createIssue,
  inBacklog,
  linkedProject,
  readIssueItem,
  replyLine,
} from "../../archon-shared/scripts/backlog.mjs";
import { LABEL, planUpkeep, readFiled } from "./alerts.mjs";
import { alertsPath, appliedPath, readJson, writeJson, writesOf } from "./run-files.mjs";
import { partsOf } from "./parts.mjs";
import { addedLedger, filedLedger, repairLedger } from "./texts.mjs";

function ensureLabel(run, repository) {
  const create = ["label", "create", LABEL, "--repo", repository, "--force", "--color", "B60205"];
  const reply = run("gh", [...create, "--description", "Filed by pbi-upkeep-queue from Dependabot alerts"]);
  if (reply.status !== 0) {
    throw new Error(`creating the ${LABEL} label failed: ${replyLine(reply)}`);
  }
}

// Plans again from a fresh read of the filed issues, so a pass that runs
// twice writes nothing twice. Every new issue's text is checked before the
// first write. A new issue is created with its markers in the body, then gets
// the comment that keeps them, then goes to Backlog: the refine queue takes
// only Backlog issues, so the comment is in place before refinement can
// rewrite the body. `done` is filled as each write lands, so a pass that
// stops still says what it wrote.
export function applyUpkeep(run, { repository, alerts, limit, runId, scratch, done }) {
  const project = linkedProject(run, repository);
  const plan = planUpkeep({ alerts, filed: readFiled(run, repository, project), limit });
  const filing = plan.actions.filter(({ kind }) => kind === "file");
  const texts = new Map(filing.map((action) => [action.key, partsOf(action, runId)]));
  const broken = [...texts].flatMap(([key, parts]) =>
    parts.filter(({ problem }) => problem).map(({ problem }) => `${key}: ${problem}`),
  );
  if (broken.length > 0) {
    throw new Error(`nothing was written: ${broken.join("; ")}`);
  }
  for (const { issue, markers } of plan.repairs) {
    postComment(run, { repository, issue, body: repairLedger(markers, runId), scratch });
    if (readIssueItem(run, { repository, issue, project }).item === null) {
      inBacklog(run, { repository, issue, project });
    }
    done.repaired.push(issue);
  }
  if (texts.size > 0) {
    ensureLabel(run, repository);
  }
  for (const action of plan.actions) {
    const numbers = action.alerts.map(({ number }) => number);
    if (action.kind === "comment") {
      postComment(run, { repository, issue: action.issue, body: addedLedger(action, runId), scratch });
      done.commented.push({ key: action.key, issue: action.issue, alerts: numbers });
      continue;
    }
    // The first part goes first, so the build queue reaches the worst alerts first.
    for (const { alerts: part, title, body } of texts.get(action.key)) {
      const what = `filing ${action.key}`;
      const issue = createIssue(run, { repository, title, body, labels: [LABEL], scratch, what });
      postComment(run, { repository, issue, body: filedLedger({ ...action, alerts: part }, runId), scratch });
      inBacklog(run, { repository, issue, project });
      done.filed.push({ key: action.key, issue, alerts: part.map(({ number }) => number) });
    }
  }
  return done;
}

export function fileCommand({ repository, dir }) {
  const { alerts, limit } = readJson(alertsPath(dir));
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  const done = { filed: [], commented: [], repaired: [], finished: false };
  try {
    applyUpkeep(runProcess, { repository, alerts, limit, runId, scratch: dir, done });
    done.finished = true;
  } finally {
    writeJson(appliedPath(dir), done);
  }
  return JSON.stringify(writesOf(done));
}
