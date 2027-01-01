const fullHead = (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/u.test(sha);
const samePull = (step, previous) => Number.isInteger(step.pull_request) && step.pull_request > 0 &&
  step.pull_request === previous.pull_request;
const changedValidHead = (step, previous) => fullHead(step.head_sha) &&
  fullHead(previous.head_sha) && step.head_sha !== previous.head_sha;

function repairHeadChanged(step, previous) {
  return step.owner === "repair-check" && samePull(step, previous) && changedValidHead(step, previous);
}

export function fewerReviewFindings(before, after) {
  const old = String(before ?? "").trim().split(/\s+/u).filter(Boolean);
  const next = String(after ?? "").trim().split(/\s+/u).filter(Boolean);
  const valid = (ids) => ids.every((id) => /^GH-[1-9]\d*$/u.test(id)) && new Set(ids).size === ids.length;
  return valid(old) && valid(next) && next.length < old.length && next.every((id) => old.includes(id));
}

export function hasReviewProgress(step, previous) {
  if (repairHeadChanged(step, previous)) return true;
  const sameReview = step.owner === "fix-pr-review" && Number.isInteger(step.pull_request) &&
    step.pull_request === previous.pull_request;
  return sameReview && fewerReviewFindings(previous.finding_ids, step.finding_ids);
}
