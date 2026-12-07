// Whether a root's pushed implementation handoff still matches its issue.
//
// The draft-PR stage takes a handoff only when its post-push proof passes
// against the issue body as it reads now. assess and next-ticket's resume
// both call a handoff current once it names the branch tip. When refinement
// edits the issue after the handoff was written, the two readings disagree:
// the root went to the draft-PR stage, which refused the handoff and asked
// implementation to rebuild it, and nothing sent it there. The route reads
// this verdict instead, so it sends such a root to implementation itself.
//
// The verdict uses dod-guard's own rules: resume-state's live-handoff rule
// for "names the tip", selectHandoff for which comment is the handoff, and
// the post-push proof the draft-PR stage runs.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ghCalls } from "../../archon-shared/scripts/gh-read.mjs";

const { classify } = await importDodGuard("skills", "next-ticket", "scripts", "resume-state-classify.mjs");
const { PROOFS } = await importDodGuard("skills", "next-ticket", "scripts", "handoff-proof-runs.mjs");
const { selectHandoff } = await importDodGuard("lib", "handoff-comments.mjs");

// `comments` is the issue's comment list as GitHub's REST API returns it,
// `login` the authenticated user, `tip` the delivery branch's remote head.
// Returns null when the handoff is not the route's business: no branch, no
// handoff, a handoff for another head (assess sends that root to
// implementation already), or one the proof cannot read. Otherwise
// {stale: false}, or {stale: true, handoff, tip, remainder}. `proof` is the
// post-push proof; tests pass their own.
export function handoffVerdict({ body, comments, login, tip, children = 0 }, proof = PROOFS["post-push"]) {
  // ASSUMPTION: a parent root's proof needs its functional-slice children's
  // evidence, which only the stages assemble. Without it the proof could call
  // a healthy handoff stale, so such a root is left to assess as before.
  if (!tip || children > 0) {
    return null;
  }
  // tipDate and ahead feed only resume-state's superseded-design rule, which
  // ahead 0 turns off; live-handoff alone is wanted here.
  if (classify({ comments, login, tip, tipDate: "", ahead: 0 }).state !== "live-handoff") {
    return null;
  }
  const picked = selectHandoff(comments, login);
  const handoff = picked.errors ? undefined : comments.find((comment) => comment.id === picked.keep.id);
  if (handoff === undefined) {
    return null;
  }
  const proved = proof({ body, handoff: handoff.body, headSha: tip, children: [] });
  if (proved.outcome === "verified") {
    return { stale: false };
  }
  if (proved.outcome !== "actionable remainder") {
    return null;
  }
  return { stale: true, handoff: handoff.id, tip, remainder: proved.remainder };
}

// gh for readHandoff's reads, each asked again after a failure that passes on
// its own (gh-read.mjs). `seams` are the tests'.
export const handoffGh = (seams = {}) =>
  ghCalls({
    ...seams,
    options: { maxBuffer: 64 * 1024 * 1024 },
    failure: (args, said) => `gh ${args.slice(0, 2).join(" ")} failed: ${said}`,
  });

// The delivery branch is `codex/<issue>-<slug>`; `branches` is the snapshot's
// branch list ({name, openPullRequest}), which holds no head.
export function deliveryBranch(branches, issue) {
  return (branches ?? []).find(({ name }) => name.startsWith(`codex/${issue}-`)) ?? null;
}

// Reads what handoffVerdict needs from GitHub. A failed read leaves the route
// as it was before this check existed, and says why for the run's log.
export function readHandoff({ repository, issue, branches }, run = handoffGh(), proof = PROOFS["post-push"]) {
  const delivery = deliveryBranch(branches, issue);
  // ASSUMPTION: only a root with no open pull request is checked, the case
  // where the draft-PR stage comes next. Once a draft exists, the handoff
  // holds a preflight checkpoint whose required checks the proof also reads,
  // so a check still running would read as a stale handoff. The stages after
  // the draft run their own proofs.
  if (delivery === null || delivery.openPullRequest === true) {
    return { verdict: null, problem: "" };
  }
  const branch = delivery.name;
  try {
    const tip = run(["api", `repos/${repository}/branches/${branch}`, "--jq", ".commit.sha"]).trim();
    const login = run(["api", "user", "--jq", ".login"]).trim();
    const { body, children } = JSON.parse(
      run(["api", `repos/${repository}/issues/${issue}`, "--jq", "{body, children: (.sub_issues_summary.total // 0)}"]),
    );
    const pages = JSON.parse(run(["api", "--paginate", "--slurp", `repos/${repository}/issues/${issue}/comments?per_page=100`]));
    const verdict = handoffVerdict({ body: body ?? "", comments: pages.flat(1), login, tip, children }, proof);
    return { verdict, problem: "" };
  } catch (error) {
    return { verdict: null, problem: `the handoff check could not read #${issue}: ${error.message.trim()}` };
  }
}
