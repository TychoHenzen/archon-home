import { git } from "./refs.mjs";

const prefix = (issue) => `refs/archon/conflict-candidates/${issue}`;
export const candidateRef = (issue, sha) => `${prefix(issue)}/${sha}`;

export function localCandidates(repo, issue) {
  const refs = git(repo, ["for-each-ref", "--format=%(objectname)", prefix(issue)]);
  return [...new Set(refs.split(/\r?\n/u).filter(Boolean))].sort();
}
