// Converts a complete change-query reply into a comparable fingerprint and
// active item/pull watch; incomplete listings remain explicitly unknown.
const newest = ({ totalCount, nodes }) => ({ count: totalCount, newest: nodes?.[0] ?? null });

// Whether GitHub listed all of `list`, which it cuts at the page size the query asks for.
const listedWhole = (list) => Array.isArray(list?.nodes) && list.totalCount <= list.nodes.length;

// The facts the watch keeps of an issue behind an active item: its comments, parent, and the counts of its
// sub-issues and blockers.
function issueFacts(content) {
  const summary = content.issueDependenciesSummary ?? {};
  return {
    comments: content.comments?.totalCount ?? null,
    parent: content.parent?.number ?? null,
    children: content.subIssuesSummary?.total ?? null,
    blockedBy: summary.blockedBy ?? null,
    blockers: summary.totalBlockedBy ?? null,
  };
}

// One active Project item as the watch keeps it, or null for an item with no issue or pull request behind
// it, which no queue takes.
function activeItem(project, { status, content }) {
  if (!Number.isInteger(content?.number)) {
    return null;
  }
  const { number, state, updatedAt, __typename: kind } = content;
  const item = { project, number, kind, status: status?.name ?? null, state: state ?? null };
  const seen = { ...item, updatedAt: updatedAt ?? null };
  return kind === "Issue" ? { ...seen, ...issueFacts(content) } : seen;
}

const byNumber = (left, right) => left.number - right.number;

// The open pull requests the query listed, sorted so two reads compare equal, or null when GitHub cut the
// list at the page size and the pick cannot judge a change against it.
function pullsOf({ openPulls }) {
  if (!listedWhole(openPulls)) {
    return null;
  }
  const pull = ({ number, headRefName, isCrossRepository: cross }) => ({ number, head: headRefName, cross });
  return openPulls.nodes.map(pull).sort(byNumber);
}

// The active items of every linked Project, sorted, or null when GitHub cut a Project's list.
function itemsOf({ projectsV2 }) {
  const projects = projectsV2?.nodes ?? [];
  if (projectsV2?.totalCount > projects.length) {
    return null;
  }
  if (!projects.every(({ active }) => listedWhole(active))) {
    return null;
  }
  const items = projects.flatMap(({ number, active }) => active.nodes.map((node) => activeItem(number, node)));
  return items.filter(Boolean).sort((left, right) => left.project - right.project || left.number - right.number);
}

const fingerprintOf = (found) => ({
  pushedAt: found.pushedAt ?? null,
  branches: found.refs?.totalCount ?? null,
  issues: newest(found.issues ?? {}),
  pullRequests: newest(found.pullRequests ?? {}),
  projects: (found.projectsV2?.nodes ?? []).map(({ number, updatedAt, items }) => ({
    number,
    updatedAt,
    items: items?.totalCount ?? null,
  })),
});

export function evidenceOf(found) {
  const watch = { branches: found.refs?.totalCount ?? null, pulls: pullsOf(found), items: itemsOf(found) };
  return { fingerprint: fingerprintOf(found), watch };
}
