// The discoveries record: one issue comment per pbi queue run on the root it
// held, listing what its stages found outside that PBI. close writes it from
// the record files the stages left, and pbi-discovery-queue reads it, decides
// each record, and writes each decision back into the same comment. The
// comment is the only store, so the pbi line keeps no state off GitHub.
//
// Every GitHub call goes through `run(command, args)`, which returns
// { status, stdout, stderr }, so the tests drive it offline.
import { LIMITS, readRecordFiles } from "./discovery-records.mjs";
import { discoveriesOf, renderComment } from "./discovery-comment.mjs";
import { listComments, postComment, markIssue } from "./discovery-github.mjs";
export { refMarker, discoveryFiled, markedRefs, recordOf, readRecordFiles } from "./discovery-records.mjs";
export { TRUSTED_AUTHORS, discoveriesOf, renderComment } from "./discovery-comment.mjs";
export { LABEL, processRunner, runProcess, listComments, readComment,
  postComment, editComment, markIssue, unmarkIssue } from "./discovery-github.mjs";

// ASSUMPTION: the comment states each record twice, as lines a person reads
// and as JSON the queue reads. With its longest decision, which may name
// another repository, a record takes at most about 3250 characters and a
// typical one about 1650, so 6000 holds one worst-case record or three
// typical ones; the rest stay in the run's artifacts and the comment counts
// them. GitHub's own limit is 65,536.
const BODY_LIMIT = 6000;
export const refOf = (issue, commentId, index) => `${issue}/${commentId}/${index}`;

export function parseRef(ref) {
  const match = /^(\d+)\/(\d+)\/(\d+)$/u.exec(String(ref));
  if (!match) {
    throw new Error(`${ref} is not an <issue>/<comment>/<index> reference`);
  }
  return { issue: Number(match[1]), commentId: Number(match[2]), index: Number(match[3]) };
}

// The fit is measured with every record at its longest decision, so the
// decisions pbi-discovery-queue writes back later keep it under BODY_LIMIT.
// ASSUMPTION: an Archon run id and a commit sha are each at most 64 characters.
// A repository name is at most 140: GitHub allows 39 for the owner and 100
// for the name.
const WIDEST_DECISION = Object.freeze({
  outcome: "drop",
  issue: Number.MAX_SAFE_INTEGER,
  repository: "x".repeat(140),
  reason: '"'.repeat(LIMITS.reason),
  run: "x".repeat(64),
  sha: "0".repeat(64),
});
const widestDecided = (records) => records.map((record) => ({ ...record, decision: WIDEST_DECISION }));

// close's half: the run's records as one comment on the root, and the label
// pbi-discovery-queue looks for. A comment this run already posted is left as
// it is, because the queue may have written decisions into it since.
export function publishDiscoveries(run, { repository, issue, queue, runId, folder, scratch }) {
  const records = readRecordFiles(folder);
  if (records.length === 0) {
    return { discoveries: 0 };
  }
  const posted = listComments(run, repository, issue)
    .map(discoveriesOf)
    .some((found) => found?.data?.run === runId);
  if (!posted) {
    const rendered = (kept, decided) =>
      renderComment({ run: runId, queue, issue, records: decided(kept), left: records.length - kept.length });
    let kept = records;
    while (rendered(kept, widestDecided).length > BODY_LIMIT && kept.length > 1) {
      kept = kept.slice(0, -1);
    }
    postComment(run, { repository, issue, body: rendered(kept, (given) => given), scratch });
  }
  markIssue(run, { repository, issue });
  return { discoveries: records.length };
}
