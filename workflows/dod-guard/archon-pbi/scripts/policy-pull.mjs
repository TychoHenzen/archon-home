// Independent, protected validation-policy PRs cannot pass the ordinary
// numbered candidate publisher. They stay with their independent reviewer;
// they do not justify starting a duplicate implementation branch.
import { PROJECT_CHANGED, ProjectChanged } from "../../archon-shared/scripts/project-changed.mjs";
import { TRUSTED_FILES } from "./pack-provenance.mjs";

const ODD = "tychohenzen/odd-assembly";
const POLICY_BRANCH = /^codex\/(?!\d+-)[a-z][a-z0-9-]*$/u;
const SHA = /^[a-f0-9]{40}$/u;
const odd = (name) => String(name ?? "").toLowerCase() === ODD;

function soleLinked(items, issue) {
  const members = items.filter(item => item.contentType === "Issue" &&
    item.content?.number === issue && odd(item.content?.repository));
  if (members.length !== 1) return null;
  const linked = (members[0].fields ?? []).filter(field => field.name === "Linked pull requests");
  const refs = linked[0]?.value;
  return linked.length === 1 && Array.isArray(refs) && refs.length === 1 && odd(refs[0].repository) ? refs[0] : null;
}

// A candidate from the classifier's Project snapshot, not yet a policy
// hold: exact live closing-issue and file evidence is checked separately.
export function policyCandidate(taken, issue) {
  if (!odd(taken.repository) || taken.defaultBranch !== "main") return null;
  const linked = soleLinked(taken.items, issue);
  if (!linked) return null;
  const pulls = taken.pullRequests.filter(pull => pull.number === linked.number && odd(pull.repository));
  if (pulls.length !== 1) return null;
  const { number, head, base, state } = pulls[0];
  const branch = head?.ref ?? "";
  if (state !== "open" || !odd(head?.repository) || !POLICY_BRANCH.test(branch) ||
      !SHA.test(head.sha) || base?.ref !== "main" || !SHA.test(base.sha)) return null;
  if (!taken.branches.some(item => item.name === branch && item.openPullRequest === true)) return null;
  return { number, branch, head: head.sha, base: base.sha };
}

function exactIdentity(pull, candidate) {
  return pull?.number === candidate.number && pull.state === "OPEN" &&
    pull.isCrossRepository === false && odd(pull.headRepository?.nameWithOwner) &&
    pull.headRefName === candidate.branch && pull.headRefOid === candidate.head &&
    pull.baseRefName === "main" && pull.baseRefOid === candidate.base;
}

function closesOnly(pull, issue) {
  const refs = pull.closingIssuesReferences;
  return refs?.totalCount === 1 && refs.nodes?.length === 1 &&
    refs.nodes[0].number === issue && odd(refs.nodes[0].repository?.nameWithOwner);
}

function policyOnly({ files }) {
  const entries = files?.nodes;
  return Boolean(entries?.length && files.totalCount === entries.length &&
    entries.every(({ path, changeType }) => TRUSTED_FILES.includes(path) &&
      ["ADDED", "DELETED", "MODIFIED"].includes(changeType)));
}

// The exact PR must still match the snapshot. A moved head or unavailable
// identity is a changed read, never a reason to run a duplicate build.
// Other branches may proceed only through their normal numeric workflow.
export function independentPolicy(issue, candidate, readPulls) {
  if (!candidate) return null;
  const [pull, ...rest] = readPulls(candidate.branch, candidate.number);
  if (rest.length || !exactIdentity(pull, candidate)) {
    throw new ProjectChanged(`${PROJECT_CHANGED}: independent candidate #${candidate.number} changed identity`);
  }
  if (!closesOnly(pull, issue) || !policyOnly(pull)) return null;
  return {
    ready: false, reviewed: false, independentPolicy: true, pullRequest: candidate.number,
    reason: `#${candidate.number} is an independent protected validation-policy PR; finish its guarded review and merge, not a duplicate build for #${issue}`,
  };
}
