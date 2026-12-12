// Decisions that name a failed run: a cancel, and a release of a park on the
// run that caused it. The digest's own lists say which runs are known,
// whatever their ids look like.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runGit } from "../../archon-worktree-cleanup/scripts/cleanup.mjs";
import { applyDecisions } from "./review.mjs";
import {
  cancel, cancellable, commentsRoute, decisionsOf, digestOf, fakeRun,
  OPEN_ID, parkComment, retired, UNDASHED, UNDASHED_TOO, unpark,
} from "./testing/fakes.mjs";

const parker = () => {
  const parked = [];
  const park = (options) => {
    parked.push(options);
    return { ok: true, problem: null };
  };
  return { parked, park };
};

test(
  "E1: a cancel of a listed failed run with a 32-character id is applied",
  () => {
    const archon = cancellable([UNDASHED]);
    const result = applyDecisions({
      run: archon.fn,
      git: runGit,
      digest: digestOf({ open: [retired(UNDASHED)] }),
      decisions: decisionsOf([cancel(UNDASHED)]),
    });
    assert.deepEqual(
      result.applied.map(({ kind, run: id }) => [kind, id]),
      [["abandon", UNDASHED]],
    );
    assert.deepEqual(result.refused, []);
    const abandon = `archon workflow abandon ${UNDASHED} --json`;
    assert.ok(archon.calls.includes(abandon));
  },
);

test(
  "E2: a transient release on a listed failed run with a 32-character id" +
    " on the same issue passes the check",
  () => {
    const { parked, park } = parker();
    const failed = {
      id: UNDASHED_TOO,
      workflow: "codex-migrate",
      project: "o/r",
      issue: 9,
      startedAt: "2026-11-19T00:00:00.000Z",
      node: "migrate",
      error: "request failed: read ECONNRESET",
    };
    const release = unpark({ type: "transient", run: UNDASHED_TOO });
    const result = applyDecisions({
      run: fakeRun([commentsRoute([parkComment])]).fn,
      git: runGit,
      park,
      digest: digestOf({ open: [failed] }),
      decisions: decisionsOf([release]),
    });
    assert.deepEqual(result.refused, []);
    assert.equal(result.applied.length, 1);
    const released = { action: "unpark", repository: "o/r", issue: 9 };
    assert.deepEqual(parked, [released]);
  },
);

test(
  "E3: a wrong decision is refused with its reason, and the other" +
    " decisions in the file are made",
  () => {
    const unknown = "0123456789abcdef0123456789abcdef";
    const archon = cancellable([UNDASHED, UNDASHED_TOO]);
    const result = applyDecisions({
      run: archon.fn,
      git: runGit,
      digest: digestOf({ open: [retired(UNDASHED), retired(UNDASHED_TOO)] }),
      decisions: decisionsOf([
        cancel(UNDASHED),
        cancel(unknown),
        cancel(UNDASHED_TOO),
      ]),
    });
    assert.deepEqual(
      result.applied.map(({ run: id }) => id),
      [UNDASHED, UNDASHED_TOO],
    );
    const reason = `run ${unknown} is not a failed run in the digest`;
    const refused = { kind: "abandon", run: unknown, reason };
    assert.deepEqual(result.refused, [refused]);
    assert.ok(!archon.calls.some((call) => call.includes(unknown)));
  },
);

const DROP =
  "Provider plugin claude protocol failed (invalid_message): " +
  "provider stream ended before settled";
const failure = (extra) => ({
  id: OPEN_ID,
  workflow: "pbi-refine-queue",
  project: "o/r",
  issue: 9,
  startedAt: "2026-11-19T00:00:00.000Z",
  node: "steps.root__refine",
  error: DROP,
  ...extra,
});
// Why apply refused a transient release of o/r#9 on the run failure(extra)
// describes, or "" when it released the park.
function transient(extra) {
  const { parked, park } = parker();
  const result = applyDecisions({
    run: fakeRun([commentsRoute([parkComment])]).fn,
    git: runGit,
    park,
    digest: digestOf({ failures: [failure(extra)] }),
    decisions: decisionsOf([unpark({ type: "transient", run: OPEN_ID })]),
  });
  assert.deepEqual(result.failed, []);
  assert.equal(parked.length, result.applied.length);
  return result.refused[0]?.reason ?? "";
}

test(
  "a transient unpark needs a failed run on the same issue that the" +
    " provider or network dropped",
  () => {
    assert.equal(transient({}), "");
    const later = { startedAt: "2026-11-21T00:00:00.000Z" };
    assert.match(transient(later), /park came before/u);
    const real = "fatal: pathspec 'a.cs.uid' did not match any files";
    assert.match(transient({ error: real }), /provider or network/u);
    assert.match(transient({ issue: 10 }), /same issue/u);
  },
);

test(
  "a transient unpark is refused on a run that failed on the same number" +
    " in another repository",
  () => {
    assert.match(transient({ project: "x/other" }), /same issue/u);
    assert.match(transient({ project: null }), /same issue/u);
  },
);

test(
  "a transient unpark releases a park after Archon itself reported the" +
    " run's failure as transient",
  () => {
    const error =
      "Node 'verify-round__verify' failed: provider reported transient: " +
      "API Error: Can't reach the API server (ENOTFOUND)";
    assert.equal(transient({ error }), "");
  },
);

test("a transient unpark releases a park after a TLS handshake timeout", () => {
  const error =
    'closure snapshot read failed: Get "https://api.github.com/repos/o/r/' +
    'issues/1301/comments?per_page=100": net/http: TLS handshake timeout';
  assert.equal(transient({ error }), "");
});

test(
  "a transient unpark releases a park after gh could not connect to" +
    " api.github.com",
  () => {
    const error =
      "pbi.mjs: gh cannot read the repository behind the run's remote " +
      "(gh repo view: error connecting to api.github.com); the GitHub " +
      "token this run uses, GH_TOKEN when it is set, needs access to " +
      "that repository";
    assert.equal(transient({ error }), "");
  },
);

const LS_REMOTE =
  "Cannot detect default branch for C:\\repo: Command failed: git -C " +
  "C:\\repo ls-remote --symref --quiet -- origin HEAD refs/heads/*";

test(
  "a transient unpark releases a park after Archon could not read the" +
    " default branch through git ls-remote",
  () => {
    const error =
      "Cannot read the base branch for this run's definitions: " +
      `${LS_REMOTE}. Pass --base, set worktree.baseBranch in ` +
      ".archon/config.yaml, or set the codebase default_branch field.";
    assert.equal(transient({ error }), "");
  },
);

test(
  "a transient unpark releases a park when Archon adds what git printed" +
    " for an outage to the ls-remote failure",
  () => {
    const access = "fatal: unable to access 'https://github.com/o/r.git/': ";
    const outages = [
      `${LS_REMOTE}\n${access}Could not resolve host: github.com`,
      `${LS_REMOTE}\n${access}The requested URL returned error: 502`,
    ];
    for (const error of outages) {
      assert.equal(transient({ error }), "", error);
    }
  },
);

test(
  "a transient unpark still releases every wording it released before",
  () => {
    const dropped = [
      DROP,
      "API Error: 429 rate_limit_error",
      "API Error: 529 overloaded_error",
      "read ECONNRESET",
      "connect ETIMEDOUT 140.82.121.6:443",
      "getaddrinfo EAI_AGAIN api.github.com",
      "socket hang up",
      "HTTP 502: Bad Gateway",
      "gh: 503 Service Unavailable",
      "HTTP 504 from api.github.com",
    ];
    for (const error of dropped) {
      assert.equal(transient({ error }), "", error);
    }
  },
);

test(
  "a transient unpark refuses a run that failed for a reason other than a" +
    " dropped connection",
  () => {
    const kept = [
      "gh: HTTP 403: Resource not accessible by personal access token " +
        "(https://api.github.com/repos/o/r/issues/9/comments)",
      "gh: Bad credentials (HTTP 401)",
      "gh: Not Found (HTTP 404)",
      "required check test failed on the pull request's head",
      "1 test failed: review.test.mjs a transient unpark",
      "fatal: pathspec 'a.cs.uid' did not match any files",
      // A missing local branch names no git ls-remote.
      "Cannot detect default branch for C:\\repo: no main or master branch",
      // git reached the remote, and the remote or this machine's setup
      // refused.
      `${LS_REMOTE}\nfatal: '../clean-origin.git' does not appear to be ` +
        "a git repository\nfatal: Could not read from remote repository.",
      `${LS_REMOTE}\nremote: Repository not found.\nfatal: repository ` +
        "'https://github.com/o/r.git/' not found",
      `${LS_REMOTE}\nfatal: unable to access 'https://github.com/o/r.git/'` +
        ": The requested URL returned error: 403",
      `${LS_REMOTE}\nfatal: Authentication failed for ` +
        "'https://github.com/o/r.git/'",
      `${LS_REMOTE}\ngit@github.com: Permission denied (publickey).\n` +
        "fatal: Could not read from remote repository.",
      `${LS_REMOTE}\nfatal: could not read Username for ` +
        "'https://github.com': terminal prompts disabled",
    ];
    for (const error of kept) {
      assert.match(transient({ error }), /provider or network/u, error);
    }
  },
);
