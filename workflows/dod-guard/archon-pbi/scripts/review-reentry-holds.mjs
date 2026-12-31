import { askedIssues } from "./ask.mjs";
import { liveWorker } from "./live-holder.mjs";
import { LIVE } from "./runs.mjs";

const ADMISSION_MS = 2 * 60_000;

export function holdsReviewReentry({ runs, repository, issue, now = Date.now() }) {
  const self = process.env.WORKFLOW_ID;
  if (askedIssues(runs, repository).has(issue)) return true;
  return hasSameIssueWorker(runs, issue, self) || hasRecentMergeAdmission(runs, now, self);
}

function hasSameIssueWorker(runs, issue, self) {
  return ["pbi-merge-work", "pbi-build-work"]
    .some((worker) => liveWorker(runs, { worker, issue, self }));
}

function hasRecentMergeAdmission(runs, now, self) {
  return runs.some((run) => isRecentUnscopedMergeAdmission(run, now, self));
}

function isRecentUnscopedMergeAdmission(run, now, self) {
  return isOtherLiveRun(run, self) &&
    isMergeWorkflow(run.workflow_name) &&
    !Number(run.metadata?.inputs?.issue) &&
    isWithinAdmissionWindow(run, now);
}

function isOtherLiveRun(run, self) {
  return run.id !== self && LIVE.has(run.status) && run.status !== "paused";
}

function isMergeWorkflow(workflow) {
  return ["pbi-merge-work", "pbi-merge-queue"].includes(workflow);
}

function isWithinAdmissionWindow(run, now) {
  const age = now - Date.parse(run.started_at ?? run.created_at);
  return age >= 0 && age < ADMISSION_MS;
}
