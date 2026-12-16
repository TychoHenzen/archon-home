// A Project that the pbi tests read as classified: two Todo roots ready for
// build, one Backlog root for refinement, and an In Progress root.

export const gateGroup = (rootIssueNumber, kind, status) => ({
  rootIssueNumber,
  order: rootIssueNumber,
  kind,
  status,
  projectStatus: status,
  reasons: [],
  unfinishedBranch: false,
  openPullRequest: false,
});
export const gateQueue = {
  groups: [gateGroup(1, "eligible", "Todo"), gateGroup(2, "eligible", "Todo"), gateGroup(3, "eligible", "Backlog"), gateGroup(4, "in-progress", "In Progress")],
  missingEvidence: [],
};
