const ODD = "tychohenzen/odd-assembly";
const POLICY_BRANCH = /^codex\/(?!\d+-)[a-z][a-z0-9-]*$/u;
const SHA = /^[a-f0-9]{40}$/u;
const odd = (name) => String(name ?? "").toLowerCase() === ODD;

function linkedIssue(item, issue) {
  return item.contentType === "Issue" && item.content?.number === issue && odd(item.content?.repository);
}

function linkedPullReference(field) {
  const refs = field?.value;
  return Array.isArray(refs) && refs.length === 1 && odd(refs[0].repository) ? refs[0] : null;
}

function soleLinked(items, issue) {
  const members = items.filter(item => linkedIssue(item, issue));
  if (members.length !== 1) return null;
  const fields = (members[0].fields ?? []).filter(field => field.name === "Linked pull requests");
  if (fields.length !== 1) return null;
  return linkedPullReference(fields[0]);
}

function linkedPull(pull, linked) { return pull.number === linked.number && odd(pull.repository); }

function hasOpenBranch(branch, branches) {
  return branches.some(item => item.name === branch && item.openPullRequest === true);
}

function validCandidateHead(head) {
  return odd(head?.repository) && POLICY_BRANCH.test(head?.ref ?? "") && SHA.test(head?.sha);
}

function validCandidateBase(base) { return base?.ref === "main" && SHA.test(base?.sha); }

function candidatePullAllowed(pull, branches) {
  return pull.state === "open" && validCandidateHead(pull.head) &&
    validCandidateBase(pull.base) && hasOpenBranch(pull.head?.ref ?? "", branches);
}

function validCandidatePull(taken, linked) {
  const pulls = taken.pullRequests.filter(pull => linkedPull(pull, linked));
  if (pulls.length !== 1) return null;
  const pull = pulls[0];
  if (!candidatePullAllowed(pull, taken.branches)) return null;
  return { number: pull.number, branch: pull.head.ref, head: pull.head.sha, base: pull.base.sha };
}

// Read the Project candidate; the live PR read verifies its identity and scope.
export function policyCandidate(taken, issue) {
  if (!odd(taken.repository) || taken.defaultBranch !== "main") return null;
  const linked = soleLinked(taken.items, issue);
  if (!linked) return null;
  return validCandidatePull(taken, linked);
}
