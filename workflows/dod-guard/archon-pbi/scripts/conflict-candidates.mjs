import { git } from "./refs.mjs";

const prefix = (issue) => `refs/archon/conflict-candidates/${issue}`;
const migration = (issue) => `refs/archon/conflict-migrations/${issue}`;
const ABSENT = "0".repeat(40);
export const candidateRef = (issue, sha) => `${prefix(issue)}/${sha}`;

function refsUnder(repo, root) {
  const rows = git(repo, ["for-each-ref", "--format=%(refname) %(objectname)", root]);
  return rows.split(/\r?\n/u).filter(Boolean).map(row => row.split(" "));
}

function ensureRef(repo, ref, sha) {
  const current = refsUnder(repo, ref).find(([name]) => name === ref)?.[1];
  if (current === sha) return;
  if (current) throw new Error(`Conflict candidate ref ${ref} names unexpected commit ${current}`);
  git(repo, ["update-ref", ref, sha, ABSENT]);
}

// A flat ref prevents Git from creating its descendants. Back up the exact
// object before CAS-deleting the flat name, then create the canonical ref.
// If a process stops between those writes, the separate migration namespace
// still keeps the commit both reachable and visible to all publication guards.
export function migrateFlatCandidate(repo, issue) {
  const flat = prefix(issue);
  const old = refsUnder(repo, flat).find(([name]) => name === flat)?.[1];
  if (old) {
    ensureRef(repo, `${migration(issue)}/${old}`, old);
    git(repo, ["update-ref", "-d", flat, old]);
  }
  for (const [backup, sha] of refsUnder(repo, migration(issue))) {
    if (backup !== `${migration(issue)}/${sha}`) {
      throw new Error(`Unexpected conflict migration ref ${backup}; no retirement made`);
    }
    ensureRef(repo, candidateRef(issue, sha), sha);
    git(repo, ["update-ref", "-d", backup, sha]);
  }
}

export function localCandidates(repo, issue) {
  const refs = [...refsUnder(repo, prefix(issue)), ...refsUnder(repo, migration(issue))];
  return [...new Set(refs.map(([, sha]) => sha))].sort();
}

export function requireCanonicalCandidates(repo, issue) {
  const flat = prefix(issue);
  if (refsUnder(repo, flat).some(([ref]) => ref === flat) || refsUnder(repo, migration(issue)).length) {
    throw new Error("Conflict candidate migration is incomplete; restart conflict checkout before publication");
  }
}
