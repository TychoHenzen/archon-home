// Independent policy PRs stay with guarded review instead of starting duplicate work.
import { PROJECT_CHANGED, ProjectChanged } from "../../archon-shared/scripts/project-changed.mjs";
import { TRUSTED_FILES } from "./pack-provenance.mjs";

const ODD = "tychohenzen/odd-assembly";
const odd = (name) => String(name ?? "").toLowerCase() === ODD;

function exactHead(pull, candidate) {
  return pull.headRefName === candidate.branch && pull.headRefOid === candidate.head;
}

function exactBase(pull, candidate) { return pull.baseRefName === "main" && pull.baseRefOid === candidate.base; }

function samePullRepository(pull) {
  return Boolean(pull) && !pull.isCrossRepository && odd(pull.headRepository?.nameWithOwner);
}

function samePullNumberState(pull, candidate) {
  return pull?.number === candidate.number && pull.state === "OPEN";
}

function exactIdentity(pull, candidate) {
  return samePullRepository(pull) && samePullNumberState(pull, candidate) &&
    exactHead(pull, candidate) && exactBase(pull, candidate);
}

function closesOnly(pull, issue) {
  const refs = pull.closingIssuesReferences;
  return refs?.totalCount === 1 && refs.nodes?.length === 1 &&
    refs.nodes[0].number === issue && odd(refs.nodes[0].repository?.nameWithOwner);
}

function policyOnly({ files }) {
  const entries = files?.nodes;
  if (!entries?.length || files.totalCount !== entries.length) return false;
  return entries.every(({ path, changeType }) =>
    TRUSTED_FILES.includes(path) && ["ADDED", "DELETED", "MODIFIED"].includes(changeType));
}

function changedIdentity(candidate) {
  return new ProjectChanged(`${PROJECT_CHANGED}: independent candidate #${candidate.number} changed identity`);
}

function liveCandidateMatches(candidate, pull, rest) {
  return rest.length === 0 && exactIdentity(pull, candidate);
}

function qualifiesAsIndependentPolicy(pull, issue) {
  return closesOnly(pull, issue) && policyOnly(pull);
}

// A moved or incomplete live read blocks duplicate delivery.
export function independentPolicy(issue, candidate, readPulls) {
  if (!candidate) return null;
  const [pull, ...rest] = readPulls(candidate.branch, candidate.number);
  if (!liveCandidateMatches(candidate, pull, rest)) throw changedIdentity(candidate);
  if (!qualifiesAsIndependentPolicy(pull, issue)) return null;
  const reason = `#${candidate.number} is an independent protected validation-policy PR; ` +
    `finish its guarded review and merge, not a duplicate build for #${issue}`;
  return {
    ready: false, reviewed: false, independentPolicy: true, pullRequest: candidate.number,
    reason,
  };
}
