// The replacement must be the exact same-repository, same-root, green draft.
import { command } from "./retention-git.mjs";
const gh = (cwd, args) => JSON.parse(command("gh", args, { cwd }));

function greenChecks(view, pull, required) {
  return view.headRefOid === pull.head.sha && required.length > 0 &&
    required.every((check) => check.state === "SUCCESS") &&
    view.statusCheckRollup.every((c) => c.conclusion === "SUCCESS");
}

function linkedIssue(linked, repository) {
  const issue = linked.length === 1 ? linked[0] : null;
  if (!issue) return null;
  const owner = `${issue.repository.owner.login}/${issue.repository.name}`;
  return owner === repository ? issue.number : null;
}
export function pullOf(root, request) {
  const number = String(request.pull);
  const pull = gh(root, ["api", `repos/${request.repository}/pulls/${number}`]);
  const view = gh(root, ["pr", "view", number, "-R", request.repository, "--json",
    "closingIssuesReferences,headRefOid,reviews,statusCheckRollup"]);
  const required = gh(root, ["pr", "checks", number, "-R", request.repository, "--required", "--json", "name,state"]);
  const remote = gh(root, ["api", `repos/${request.repository}/git/ref/heads/${pull.head.ref}`]);

  const repo = gh(root, ["api", `repos/${request.repository}`]);
  const sameRepository = pull.head.repo.full_name === request.repository &&
    pull.base.repo.full_name === request.repository;
  return { open: pull.state === "open", draft: pull.draft, sameRepository,
    defaultBase: pull.base.ref === repo.default_branch, branch: pull.head.ref,
    head: pull.head.sha, remoteHead: remote.object.sha,
    issue: linkedIssue(view.closingIssuesReferences, request.repository),
    unreviewed: view.reviews.length === 0, green: greenChecks(view, pull, required) };
}

export function compareHeads(root, request, oldHead) {
  const compare = gh(root, ["api", `repos/${request.repository}/compare/${oldHead}...${request.head}`]);
  return { base: compare.base_commit.sha, mergeBase: compare.merge_base_commit.sha,
    descendant: ["ahead", "identical"].includes(compare.status) };
}