// What the daily review's tests share: a fake gh and archon, a digest and a
// decisions file to apply, and the parked issue o/r#9 they act on.

export const PARK = (blocked, unblocks) =>
  "## Parked\n\n<!-- dod-guard-parked -->\n\n" +
  `Blocked: ${blocked}\nUnblocks when: ${unblocks}`;
export const ok = (stdout) => ({
  status: 0,
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
  stderr: "",
});

export const OPEN_ID = "11111111-1111-4111-8111-111111111111";
export const digestOf = (extra = {}) => ({
  limit: 10,
  writable: ["o/r", "o/pack"],
  parks: [{ repository: "o/r", issue: 9, comment: 1 }],
  failures: [],
  open: [],
  ...extra,
});
export const decisionsOf = (actions, extra = {}) => ({
  actions,
  findings: [],
  owner: [],
  summary: "s",
  ...extra,
});
export const unpark = (when) => ({
  kind: "unpark",
  repository: "o/r",
  issue: 9,
  comment: 1,
  when,
  reason: "r",
});

// A fake gh and archon that answer only what a test names; any other call
// fails the test.
export function fakeRun(routes) {
  const calls = [];
  const fn = (command, args) => {
    const joined = `${command} ${args.join(" ")}`;
    calls.push(joined);
    const route = routes.find(([prefix]) => joined.startsWith(prefix));
    if (!route) throw new Error(`unexpected call: ${joined}`);
    const [, reply] = route;
    return typeof reply === "function" ? reply(joined) : reply;
  };
  return { fn, calls };
}
const COMMENTS = "gh api --paginate --slurp repos/o/r/issues/9/comments";
export const commentsRoute = (comments) => [COMMENTS, ok([comments])];
export const parkComment = {
  id: 1,
  author_association: "OWNER",
  created_at: "2026-11-20T00:00:00Z",
  body: PARK("waits on #4", "#4 merges"),
};

// Failed runs of some workflows (probe-select, codex-migrate) have ids of 32
// hex characters with no dashes.
export const UNDASHED = "6d268c3d1b6ac032af0b588d4f739f1e";
export const UNDASHED_TOO = "b43d1f8bdce29f4669fc4fb7c3c198b2";
// A failed run nobody needs: its workflow is gone and it has no worktree.
export const retired = (id) => ({
  id,
  workflow: "probe-select",
  binding: null,
  project: "o/r",
  issue: null,
  stale: {
    kind: "workflow-removed",
    reason: "its workflow probe-select is no longer installed",
  },
});
const WORKFLOWS = ok({ workflows: [{ name: "pbi-build-queue" }] });
const FAILED = ok({ status: "failed", working_path: null, metadata: {} });
const CANCELLED = ok({ ok: true, status: "cancelled" });
// An archon that can cancel each of the runs ids names.
export const cancellable = (ids) =>
  fakeRun([
    ["archon workflow list --json", WORKFLOWS],
    ["archon version", ok("Archon CLI v0.19.0\n")],
    ...ids.flatMap((id) => [
      [`archon workflow get ${id} --json`, FAILED],
      [`archon workflow abandon ${id} --json`, CANCELLED],
    ]),
  ]);
export const cancel = (id) => ({ kind: "abandon", run: id, reason: "r" });
