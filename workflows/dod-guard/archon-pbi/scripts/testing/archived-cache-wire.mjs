// Turn the archived canonical watch into the protocol seam. These are captured
// watch facts, not a reconstruction claimed to be the original raw HTTP reply.
const list = ({ count, newest }) => ({ totalCount: count, nodes: newest ? [newest] : [] });
const whole = (nodes) => ({ totalCount: nodes.length, nodes });
const issueFacts = (item) => ({
  comments: { totalCount: item.comments },
  parent: item.parent ? { number: item.parent } : null,
  subIssuesSummary: { total: item.children },
  issueDependenciesSummary: { blockedBy: item.blockedBy, totalBlockedBy: item.blockers },
});
function active(item) {
  const { kind, number, state, updatedAt, status } = item;
  return {
    status: { name: status },
    content: { __typename: kind, number, state, updatedAt, ...(kind === "Issue" ? issueFacts(item) : {}) },
  };
}
const openPull = ({ number, head, cross }) => ({ number, headRefName: head, isCrossRepository: cross });
const project = (one, watch) => ({
  number: one.number,
  updatedAt: one.updatedAt,
  items: { totalCount: one.items },
  active: whole(watch.items.filter((item) => item.project === one.number).map(active)),
});
export function probeReply({ fingerprint: facts, watch }) {
  return {
    pushedAt: facts.pushedAt,
    refs: { totalCount: facts.branches },
    issues: list(facts.issues),
    pullRequests: list(facts.pullRequests),
    openPulls: whole(watch.pulls.map(openPull)),
    projectsV2: whole(facts.projects.map((one) => project(one, watch))),
  };
}
const reference = ({ number, repository }) => ({ number, repository: { nameWithOwner: repository } });
const comment = ({ id, body, author_association }) => ({ databaseId: id, body, authorAssociation: author_association });
const blocker = (one) => ({ ...reference(one), state: one.state });
export function changedIssue({ snapshot }) {
  const issue = snapshot.issues.find(({ number }) => number === 256);
  return {
    number: issue.number, state: issue.state, title: issue.title, body: issue.body ?? "",
    labels: { nodes: [] }, comments: whole(issue.comments.map(comment)),
    parent: issue.parent ? reference(issue.parent) : null,
    subIssues: whole(issue.children.map(reference)), blockedBy: whole(issue.blockedBy.map(blocker)),
  };
}
