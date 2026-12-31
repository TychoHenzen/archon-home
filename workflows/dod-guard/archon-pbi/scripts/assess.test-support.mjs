export const HEAD = "a".repeat(40);
export const OLD = "b".repeat(40);
export const BRANCH = "codex/5-thing";
export const ORDINARY = "## Convergence\n\n- Handoff: none, ordinary path\n";

export const branch = (name = BRANCH, sha = HEAD) => ({ ref: `refs/heads/${name}`, object: { sha } });
export const review = { databaseId: 1, body: `<!-- dod-guard:review-pr head=${HEAD} recommendation=APPROVE -->` };
export const thread = (id, isResolved = false) => ({ isResolved, comments: { nodes: [{ databaseId: id }] } });
export const pull = ({ mergeable = "MERGEABLE", head = HEAD, body = "",
  reviews = [], threads = [], more = false } = {}) => ({
  number: 7,
  isCrossRepository: false,
  mergeable,
  headRefOid: head,
  body,
  reviews: { pageInfo: { hasNextPage: more }, nodes: reviews },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads },
});
export const reviewed = (extra = {}) => pull({ reviews: [review], ...extra });
export const check = (name, conclusion, { isRequired = true, startedAt = "2026-12-01T00:00:00Z" } = {}) => ({
  __typename: "CheckRun",
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  startedAt,
  isRequired,
});
export const checksAt = (nodes = [check("ci", "SUCCESS")], oid = HEAD) => ({
  oid,
  statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes } },
});

export const row = (headSha, state = "present") => ({ context: "ci", provider: "github-actions", workflow: "ci", runId: 1, ref: "x", headSha, state });
const fenced = (value) => ["```json", JSON.stringify(value), "```"];
export function handoff({ head = HEAD, checkpoint = [row(HEAD)], at = "2026-12-01T00:00:00Z", id = 100 } = {}) {
  const lines = ["## Implementation handoff", "", "## Acceptance matrix", "", ...fenced({ headSha: head, rows: [] })];
  if (checkpoint) {
    lines.push("", "## Preflight checkpoint", "", ...fenced(checkpoint));
  }
  return { id, user: { login: "me" }, author_association: "OWNER", created_at: at, body: lines.join("\n") };
}
export const stepPlan = {
  id: 50, user: { login: "me" }, author_association: "OWNER",
  created_at: "2026-11-30T00:00:00Z", body: "## Step plan: T1\n\nDo it.",
};

const queryKind = (query) => query.includes("closedByPullRequestsReferences") ? "linked" :
  query.includes("pullRequests(") ? "pulls" : "checks";
const requestKind = (args) => {
  const [, what] = args;
  if (what === "graphql") return queryKind(args.find((arg) => arg.startsWith("query=")) ?? "");
  if (what.includes("matching-refs")) return "matching-refs";
  return what;
};
const repositoryResponse = (repository) => JSON.stringify({ data: { repository } });
const responseHandlers = ({ refs, answers, checks, linked, comments }) => ({
  pulls: () => {
    const nodes = answers.length > 1 ? answers.shift() : answers[0];
    return repositoryResponse({ pullRequests: { nodes } });
  },
  linked: () => {
    const connection = Array.isArray(linked) ? { pageInfo: { hasNextPage: false }, nodes: linked } : linked;
    return repositoryResponse({
      defaultBranchRef: { name: "main" }, issue: { closedByPullRequestsReferences: connection },
    });
  },
  checks: () => repositoryResponse({ pullRequest: { commits: { nodes: [{ commit: checks }] } } }),
  "matching-refs": () => JSON.stringify(refs),
  user: () => "me\n",
  "--paginate": () => JSON.stringify([comments]),
  issue: () => JSON.stringify({ body: "" }),
});

// A fake gh: answers each read from `state`, records every call, and fails a
// read whose answer is an Error. `pulls` may be a list of answers, one per read.
export function github({ refs = [branch()], pulls = [], checks = checksAt(),
  comments = [stepPlan, handoff()], linked = [], fail = "" } = {}) {
  const calls = [];
  const answers = Array.isArray(pulls[0]) ? [...pulls] : [pulls];
  const responses = responseHandlers({ refs, answers, checks, linked, comments });
  const gh = (args) => {
    const kind = requestKind(args);
    calls.push(kind === "matching-refs" ? args.find((arg) => arg.includes("matching-refs")) : kind);
    if (fail && kind.includes(fail)) throw new Error(`gh ${fail} failed: HTTP 502`);
    const issueRead = kind.startsWith("repos/") && kind.includes("/issues/");
    const response = responses[kind] ?? (issueRead ? responses.issue : null);
    if (!response) throw new Error(`unexpected gh ${args.join(" ")}`);
    return response();
  };
  return { gh, calls };
}

export const linkedPull = (extra = {}) => ({
  number: 7, state: "OPEN", isCrossRepository: false,
  headRefName: BRANCH, headRefOid: HEAD, baseRefName: "main",
  repository: { nameWithOwner: "o/r" }, ...extra,
});
export const legacy = (linked = [linkedPull()], extra = {}) => ({
  comments: [], pulls: [pull({ body: ORDINARY })], linked, ...extra,
});
