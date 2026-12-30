import assert from "node:assert/strict";
import { test } from "node:test";
import { assess, assessGh } from "./assess.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const BRANCH = "codex/5-thing";
const ORDINARY = "## Convergence\n\n- Handoff: none, ordinary path\n";

const branch = (name = BRANCH, sha = HEAD) => ({ ref: `refs/heads/${name}`, object: { sha } });
const review = { databaseId: 1, body: `<!-- dod-guard:review-pr head=${HEAD} recommendation=APPROVE -->` };
const thread = (id, isResolved = false) => ({ isResolved, comments: { nodes: [{ databaseId: id }] } });
const pull = ({ mergeable = "MERGEABLE", head = HEAD, body = "", reviews = [], threads = [], more = false } = {}) => ({
  number: 7,
  isCrossRepository: false,
  mergeable,
  headRefOid: head,
  body,
  reviews: { pageInfo: { hasNextPage: more }, nodes: reviews },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads },
});
const reviewed = (extra = {}) => pull({ reviews: [review], ...extra });
const check = (name, conclusion, { isRequired = true, startedAt = "2026-12-01T00:00:00Z" } = {}) => ({
  __typename: "CheckRun",
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  startedAt,
  isRequired,
});
const checksAt = (nodes = [check("ci", "SUCCESS")], oid = HEAD) => ({
  oid,
  statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes } },
});

const row = (headSha, state = "present") => ({ context: "ci", provider: "github-actions", workflow: "ci", runId: 1, ref: "x", headSha, state });
const fenced = (value) => ["```json", JSON.stringify(value), "```"];
function handoff({ head = HEAD, checkpoint = [row(HEAD)], at = "2026-12-01T00:00:00Z", id = 100 } = {}) {
  const lines = ["## Implementation handoff", "", "## Acceptance matrix", "", ...fenced({ headSha: head, rows: [] })];
  if (checkpoint) {
    lines.push("", "## Preflight checkpoint", "", ...fenced(checkpoint));
  }
  return { id, user: { login: "me" }, author_association: "OWNER", created_at: at, body: lines.join("\n") };
}
const stepPlan = { id: 50, user: { login: "me" }, author_association: "OWNER", created_at: "2026-11-30T00:00:00Z", body: "## Step plan: T1\n\nDo it." };

// A fake gh: answers each read from `state`, records every call, and fails a
// read whose answer is an Error. `pulls` may be a list of answers, one per read.
function github({ refs = [branch()], pulls = [], checks = checksAt(),
  comments = [stepPlan, handoff()], linked = [], fail = "" } = {}) {
  const calls = [];
  const answers = Array.isArray(pulls[0]) ? [...pulls] : [pulls];
  const gh = (args) => {
    const [, what] = args;
    const query = args.find((arg) => arg.startsWith("query=")) ?? "";
    const queryKind = query.includes("closedByPullRequestsReferences") ? "linked" :
      query.includes("pullRequests(") ? "pulls" : "checks";
    const kind = what === "graphql" ? queryKind : what;
    calls.push(kind);
    if (fail && kind.includes(fail)) {
      throw new Error(`gh ${fail} failed: HTTP 502`);
    }
    if (kind === "pulls") {
      const nodes = answers.length > 1 ? answers.shift() : answers[0];
      return JSON.stringify({ data: { repository: { pullRequests: { nodes } } } });
    }
    if (kind === "linked") {
      const connection = Array.isArray(linked) ? { pageInfo: { hasNextPage: false }, nodes: linked } : linked;
      const issue = { closedByPullRequestsReferences: connection };
      return JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main" }, issue } } });
    }
    if (kind === "checks") {
      return JSON.stringify({ data: { repository: { pullRequest: { commits: { nodes: [{ commit: checks }] } } } } });
    }
    if (kind.includes("matching-refs")) {
      return JSON.stringify(refs);
    }
    if (kind === "user") {
      return "me\n";
    }
    if (kind === "--paginate") {
      return JSON.stringify([comments]);
    }
    if (kind === "repos/o/r/issues/5") {
      return JSON.stringify({ body: "## Acceptance criteria\n\n- [ ] it works\n" });
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, calls };
}

function run(state = {}, inputs = {}) {
  const { gh, calls } = github(state);
  const waits = [];
  const result = assess({ repository: "o/r", issue: "5", build: "plan", ...inputs }, gh, (ms) => waits.push(ms));
  return { ...result, calls, waits };
}

const owner = (state, inputs) => run(state, inputs).owner;

test("a root with no delivery branch goes to implementation on either build", () => {
  assert.equal(owner({ refs: [] }), "next-ticket");
  assert.equal(owner({ refs: [] }, { build: "tdd" }), "next-ticket");
  const result = run({ refs: [] });
  assert.equal(result.by, "script");
  assert.equal(result.branch, "");
  assert.equal(result.pull_request, 0);
});

test("a structured root whose handoff names another head goes back to implementation", () => {
  const result = run({ comments: [stepPlan, handoff({ head: OLD })], pulls: [reviewed()] });
  assert.equal(result.owner, "next-ticket");
  assert.equal(result.branch, BRANCH);
  assert.equal(result.pull_request, 7);
  assert.match(result.reason, /no pushed handoff names codex\/5-thing's head aaaaaaa/u);
  assert.equal(owner({ comments: [stepPlan] }), "next-ticket");
});

test("a conflict comes before every rule after implementation", () => {
  assert.equal(owner({ pulls: [pull({ mergeable: "CONFLICTING" })] }), "conflict-triage");
  assert.equal(owner({ pulls: [reviewed({ mergeable: "CONFLICTING", threads: [thread(9)] })] }), "conflict-triage");
});

test("a mergeability GitHub has not worked out is read again, then left to the session", () => {
  const settled = run({ pulls: [[pull({ mergeable: "UNKNOWN" })], [pull()]] });
  assert.equal(settled.owner, "review-pr");
  assert.deepEqual(settled.waits, [3000]);
  const unknown = run({ pulls: [pull({ mergeable: "UNKNOWN" })] });
  assert.equal(unknown.by, "session");
  assert.equal(unknown.waits.length, 3);
  assert.match(unknown.reason, /mergeability as UNKNOWN/u);
});

test("a structured root goes to the draft stage until its checkpoint is bound to the head", () => {
  assert.equal(owner({ pulls: [] }), "submit-draft-pr");
  assert.equal(owner({ comments: [stepPlan, handoff({ checkpoint: null })], pulls: [pull()] }), "submit-draft-pr");
  assert.equal(owner({ comments: [stepPlan, handoff({ checkpoint: [row(OLD)] })], pulls: [pull()] }), "submit-draft-pr");
  assert.equal(owner({ comments: [stepPlan, handoff({ checkpoint: [] })], pulls: [pull()] }), "submit-draft-pr");
});

test("pending checks bound to the head still count as a converged draft", () => {
  assert.equal(owner({ comments: [stepPlan, handoff({ checkpoint: [row(HEAD, "pending")] })], pulls: [pull()] }), "review-pr");
});

test("the newest handoff is the one read", () => {
  const older = handoff({ id: 90, at: "2026-11-30T12:00:00Z", checkpoint: null });
  assert.equal(owner({ comments: [stepPlan, older, handoff()], pulls: [pull()] }), "review-pr");
});

test("an ordinary root goes to the draft stage until its pull request declares the ordinary path", () => {
  for (const build of ["tdd", "plain"]) {
    const spec = { build };
    assert.equal(owner({ pulls: [] }, spec), "submit-draft-pr", build);
    assert.equal(owner({ pulls: [pull({ body: "## Convergence\n\n- Handoff: something\n" })] }, spec), "submit-draft-pr", build);
    assert.equal(owner({ pulls: [pull({ body: ORDINARY })] }, spec), "review-pr", build);
  }
});

test("a spec build reads no issue comments", () => {
  for (const build of ["tdd", "plain"]) {
    const { calls } = run({ pulls: [pull({ body: ORDINARY })] }, { build });
    assert.deepEqual(calls, ["repos/o/r/git/matching-refs/heads/codex/5-", "pulls", "checks"], build);
  }
});

test("a reviewed pull request with unresolved threads goes to the review fix with every thread id", () => {
  const threads = [thread(11), thread(12, true), thread(13)];
  const result = run({ pulls: [reviewed({ threads })] });
  assert.equal(result.owner, "fix-pr-review");
  assert.equal(result.finding_ids, "GH-11 GH-13");
  assert.equal(result.pull_request, 7);
});

test("an unresolved thread before the review is still a review", () => {
  assert.equal(owner({ pulls: [pull({ threads: [thread(11)] })] }), "review-pr");
});

test("a failed required check at the head goes to the check repair", () => {
  const failed = checksAt([check("ci", "FAILURE"), check("lint", "SUCCESS")]);
  const result = run({ pulls: [reviewed()], checks: failed });
  assert.equal(result.owner, "repair-check");
  assert.match(result.reason, /required checks failed at aaaaaaa: ci/u);
  assert.equal(result.head_sha, reviewed().headRefOid);
  assert.equal(owner({ pulls: [reviewed()], checks: checksAt([check("ci", "CANCELLED")]) }), "repair-check");
});

test("a check that is not required, or was rerun green, fails nothing", () => {
  const optional = checksAt([check("codeql", "FAILURE", { isRequired: false }), check("ci", "SUCCESS")]);
  assert.equal(owner({ pulls: [reviewed()], checks: optional }), "complete-pr");
  const rerun = checksAt([
    check("ci", "FAILURE", { startedAt: "2026-12-01T00:00:00Z" }),
    check("ci", "SUCCESS", { startedAt: "2026-12-01T01:00:00Z" }),
  ]);
  assert.equal(owner({ pulls: [reviewed()], checks: rerun }), "complete-pr");
});

test("a reviewed pull request with no open thread goes to the merge, even while checks run", () => {
  assert.equal(owner({ pulls: [reviewed()] }), "complete-pr");
  assert.equal(owner({ pulls: [reviewed()], checks: checksAt([check("ci", null)]) }), "complete-pr");
  assert.equal(owner({ pulls: [reviewed({ body: ORDINARY })] }, { build: "tdd" }), "complete-pr");
});

test("a plan build with no step plan, handoff or structured record is left to the session", () => {
  const result = run({ comments: [], pulls: [pull()] });
  assert.equal(result.by, "session");
  assert.match(result.reason, /carries no step plan, handoff or structured record/u);
});

const linkedPull = (extra = {}) => ({
  number: 7, state: "OPEN", isCrossRepository: false,
  headRefName: BRANCH, headRefOid: HEAD, baseRefName: "main",
  repository: { nameWithOwner: "o/r" }, ...extra,
});
const legacy = (linked = [linkedPull()], extra = {}) => ({
  comments: [], pulls: [pull({ body: ORDINARY })], linked, ...extra,
});

test("legacy unmarked ordinary work routes the actual linked PR, not guessed implementation", () => {
  const result = run(legacy());
  assert.equal(result.owner, "review-pr");
  assert.equal(result.pull_request, 7);
  assert.equal(result.branch, BRANCH);
  assert.equal(result.by, "script");
  const after = run(legacy(undefined, { pulls: [reviewed({ body: ORDINARY })] }));
  assert.equal(after.owner, "complete-pr");
  const withThreads = legacy(undefined, { pulls: [reviewed({ body: ORDINARY, threads: [thread(11)] })] });
  assert.equal(run(withThreads).owner, "fix-pr-review");
});

test("legacy ordinary proof requires a unique exact open same-repo default-base closing link", () => {
  for (const links of [[], [linkedPull(), linkedPull({ number: 8 })], [linkedPull({ state: "CLOSED" })],
    [linkedPull({ isCrossRepository: true })], [linkedPull({ repository: { nameWithOwner: "other/r" } })],
    [linkedPull({ headRefOid: OLD })], [linkedPull({ headRefName: "codex/5-other" })],
    [linkedPull({ baseRefName: "other" })], { pageInfo: { hasNextPage: true }, nodes: [linkedPull()] }]) {
    assert.equal(run(legacy(links)).by, "session");
  }
  assert.equal(run(legacy(undefined, { refs: [branch(), branch("codex/5-other")] })).by, "session");
  assert.equal(run(legacy(undefined, { pulls: [pull({ body: ORDINARY }), { ...pull(), number: 8 }] })).by, "session");
  assert.equal(run(legacy(undefined, { pulls: [pull()] })).by, "session");
});

test("linked ordinary declaration never overrides an actual structured handoff", () => {
  const state = legacy(undefined, { comments: [stepPlan, handoff({ head: OLD })] });
  assert.equal(run(state).owner, "next-ticket");
});

test("the owner's answer goes to the session before anything is read", () => {
  const result = run({}, { answer: "4242" });
  assert.equal(result.by, "session");
  assert.deepEqual(result.calls, []);
  assert.match(result.reason, /comment 4242/u);
});

test("a reroute's chosen stage wins, with the pull request and threads read for it", () => {
  const result = run({ pulls: [reviewed({ threads: [thread(21)] })] }, { chose: "complete-pr" });
  assert.equal(result.owner, "complete-pr");
  assert.equal(result.finding_ids, "");
  const fix = run({ pulls: [reviewed({ threads: [thread(21)] })] }, { chose: "fix-pr-review" });
  assert.equal(fix.owner, "fix-pr-review");
  assert.equal(fix.finding_ids, "GH-21");
  assert.ok(!fix.calls.includes("user"), "a reroute reads no issue comments");
  assert.equal(run({}, { chose: "refine" }).by, "session");
});

test("a reroute to a stage whose branch or pull request is gone goes to the session", () => {
  for (const chose of ["conflict-triage", "review-pr", "fix-pr-review", "repair-check", "complete-pr"]) {
    const result = run({}, { chose });
    assert.equal(result.by, "session", chose);
    assert.match(result.reason, /no open pull request/u);
  }
  const submit = run({ refs: [] }, { chose: "submit-draft-pr" });
  assert.equal(submit.by, "session");
  assert.match(submit.reason, /no branch/u);
  assert.equal(run({}, { chose: "submit-draft-pr" }).owner, "submit-draft-pr");
  assert.equal(run({ refs: [] }, { chose: "next-ticket" }).owner, "next-ticket");
});

test("whatever the rules cannot settle goes to the session", () => {
  const two = run({ refs: [branch(), branch("codex/5-other")] });
  assert.equal(two.by, "session");
  assert.match(two.reason, /several codex\/5- branches/u);
  assert.equal(run({ pulls: [pull(), { ...pull(), number: 8 }] }).by, "session");
  assert.equal(run({ pulls: [pull({ head: OLD })] }).by, "session");
  assert.equal(run({ pulls: [pull({ more: true })] }).by, "session");
  assert.equal(run({ pulls: [reviewed()], checks: checksAt(undefined, OLD) }).by, "session");
  const failed = run({ fail: "pulls" });
  assert.equal(failed.by, "session");
  assert.match(failed.reason, /a GitHub read failed: gh pulls failed: HTTP 502/u);
});

test("the session's placeholder still fits the assessed output", () => {
  const result = run({ fail: "matching-refs" });
  assert.deepEqual(Object.keys(result).filter((key) => !["calls", "waits"].includes(key)), [
    "by",
    "owner",
    "pull_request",
    "branch",
    "finding_ids",
    "reason",
  ]);
  assert.equal(result.owner, "blocked");
});

test("inputs that could read as a path or an option are refused", () => {
  const { gh } = github();
  assert.throws(() => assess({ repository: "-o/r", issue: "5", build: "plan" }, gh, () => {}), /owner\/name/u);
  assert.throws(() => assess({ repository: "o/r", issue: "5;x", build: "plan" }, gh, () => {}), /issue number/u);
  assert.throws(() => assess({ repository: "o/r", issue: "5", build: "spec" }, gh, () => {}), /plan, tdd or plain/u);
});

test("assess asks gh again after a read that timed out in the TLS handshake", () => {
  const { gh, calls } = github({ refs: [] });
  const waits = [];
  let asked = 0;
  const spawn = (command, args) => {
    asked += 1;
    return asked === 1 ? { status: 1, stdout: "", stderr: "net/http: TLS handshake timeout\n" } : { status: 0, stdout: gh(args), stderr: "" };
  };
  const retrying = assessGh({ spawn, pauses: [2000, 8000], pause: (milliseconds) => waits.push(milliseconds) });

  const result = assess({ repository: "o/r", issue: "5", build: "tdd" }, retrying, () => {});
  assert.deepEqual([result.by, result.owner], ["script", "next-ticket"]);
  assert.equal(asked, calls.length + 1);
  assert.deepEqual(waits, [2000]);
});

test("ready ordinary pull requests can be reviewed without draft edits or skipping missing evidence", () => {
  const spec = { build: "plain" };
  const ready = { ...pull(), isDraft: false };
  assert.equal(owner({ pulls: [ready] }, spec), "review-pr");
  assert.equal(run({ pulls: [{ ...reviewed(), isDraft: false }] }, spec).by, "session");
  assert.equal(owner({ pulls: [{ ...ready, isDraft: true }] }, spec), "submit-draft-pr");
  assert.equal(run({ pulls: [ready] }, { ...spec, chose: "submit-draft-pr" }).by, "session");
});

test("repair returns the same reviewed draft to complete-pr without another review", () => {
  const ordinary = reviewed({ body: ORDINARY });
  const ready = { ...ordinary, isDraft: false };
  const draft = { ...ordinary, isDraft: true };
  const failed = run({ pulls: [ready], checks: checksAt([check("ci", "FAILURE")]) });
  assert.equal(failed.owner, "repair-check");
  const next = run({ pulls: [draft], checks: checksAt([check("ci", "SUCCESS")]) });
  assert.equal(next.owner, "complete-pr");
  assert.equal(next.pull_request, failed.pull_request);
});

test("the first review survives a findings fix and CI repair on two later commits", () => {
  const firstReview = {
    databaseId: 55,
    body: `<!-- dod-guard:review-pr head=${HEAD} recommendation=REQUEST_CHANGES -->`,
  };
  const fixedHead = OLD;
  const repairedHead = "c".repeat(40);
  const stages = [
    {
      head: HEAD,
      threads: [thread(11)],
      checks: [check("ci", "SUCCESS"), check("lint", "SUCCESS")],
      expected: "fix-pr-review",
    },
    {
      head: fixedHead,
      threads: [thread(11, true)],
      checks: [check("ci", "SUCCESS"), check("lint", "FAILURE")],
      expected: "repair-check",
    },
    {
      head: repairedHead,
      threads: [thread(11, true)],
      checks: [check("ci", "SUCCESS"), check("lint", "SUCCESS")],
      expected: "complete-pr",
    },
  ];

  for (const { head, threads, checks, expected } of stages) {
    const actual = run({
      refs: [branch(BRANCH, head)],
      pulls: [pull({ body: ORDINARY, head, reviews: [firstReview], threads })],
      checks: checksAt(checks, head),
    }, { build: "tdd" });
    assert.equal(actual.owner, expected, `head ${head}`);
    assert.equal(actual.pull_request, 7);
  }
});
