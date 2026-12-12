// The owner's plain replies on a refined issue. Refinement tells the owner
// that a reply overrules one of its decisions, and a later refinement reads
// that reply as its direction (commands/refine.md). Until this file, nothing
// read the reply: dod-guard's classifier marks a Todo root needs-refinement
// only for an unreadable body or a `## Refine again` record, and it reads no
// free-text comment on purpose, because every comment a session posts carries
// the owner's token. So the build queue built the decision the owner had
// rejected, and the owner found out from the pull request (#86).
//
// The snapshot cannot tell who wrote a comment, since the workflow posts
// with the owner's own token. It tells a workflow's comment from a person's by
// its shape instead: every record the workflow or dod-guard writes starts with
// a `## ` heading or carries a `<!-- marker -->` line (stage-rules.md, "Every
// comment starts with a heading"), and a plain reply has neither.
//
// A reply is unread until refinement has been handed it. Route hands the
// unread replies to the refine step as its direction, and settle posts one
// `## Owner replies read` record naming the newest of them, so the same reply
// never sends the issue back twice and a later one still does.

import { TRUSTED_AUTHORS } from "./discoveries.mjs";
import { oneLine } from "./route.mjs";

export const READ_HEADING = "## Owner replies read";
const READ_MARKER = /^<!-- pbi-replies-read upto=(\d+) -->$/mu;
const lines = (text) => String(text ?? "").replace(/\r\n/gu, "\n");

// Whether a comment is a record the workflow or dod-guard wrote, as opposed to
// a person's reply: it opens with a level-2 heading, or has a marker comment
// on a line of its own. A person's quote of a record starts each line with
// `>`, so the quote is still a reply.
export function isRecordBody(body) {
  const text = lines(body);
  return /^\s*##[ \t]/u.test(text) || /^<!--/mu.test(text);
}

const trusted = (comment) => TRUSTED_AUTHORS.has(comment?.author_association);

// The id of the newest reply that a `## Owner replies read` record names, or 0.
function readUpTo(comments) {
  const stamps = (Array.isArray(comments) ? comments : [])
    .filter((comment) => trusted(comment) && lines(comment.body).startsWith(READ_HEADING))
    .map((comment) => Number(READ_MARKER.exec(lines(comment.body))?.[1] ?? 0));
  return Math.max(0, ...stamps);
}

// The owner's replies that refinement has not been handed, oldest first:
// comments by someone with write access that no record shape marks as the
// workflow's, newer than the newest record of replies read. `comments` is the
// issue's comment list, oldest first, with each comment's id, body and
// author association.
export function unreadReplies(comments) {
  const read = readUpTo(comments);
  return (Array.isArray(comments) ? comments : [])
    .filter((comment) => trusted(comment) && !isRecordBody(comment.body) && Number(comment.id) > read)
    .filter((comment) => lines(comment.body).trim() !== "")
    .map((comment) => ({ id: Number(comment.id), body: lines(comment.body).trim() }));
}

// What the queue reads as the reason to refine a Todo root again.
export function replyReason(number, replies) {
  const ids = replies.map(({ id }) => id).join(", ");
  return (
    `issue #${number} has a reply from the owner after its latest refinement (comment ${ids}), ` +
    "which refinement reads as its direction"
  );
}

// A Todo root that is ready to build, sent back to refinement while the owner
// has a reply that refinement has not read. A root held for any other reason
// stays held, and a root in any other status is left alone: a reply after the
// build has started neither stops nor restarts it (#86, design decision 2).
// `replied` lets the refine queue take the root past its Todo limit, since the
// root is refined already and returns to Todo, and the owner's reply should not
// wait behind other roots' builds.
export function replyGroup(group, comments) {
  if (group.kind !== "eligible" || group.projectStatus !== "Todo") {
    return group;
  }
  const replies = unreadReplies(comments);
  if (replies.length === 0) {
    return group;
  }
  const reasons = [...group.reasons, replyReason(group.rootIssueNumber, replies)];
  return { ...group, kind: "needs-refinement", reasons, replied: true };
}

// The direction a refine step gets: what the owner wrote, in the owner's own
// words, and what to do with it. Refinement changes only what a reply
// overrules, and changes nothing for a reply that overrules nothing.
export function repliesNote(replies) {
  const said = replies.map(({ id, body }) => `Comment ${id}: ${oneLine(body)}`).join(" ");
  return (
    "The owner replied on this issue after its latest refinement. Read each reply as the owner's own direction. " +
    "Where a reply overrules a decision or an example, change what rests on it to follow the reply, and where it " +
    "overrules nothing, change nothing. The owner's replies, oldest first: " +
    said
  );
}

// The pending replies as the step's direction, or null: `id` is the newest
// reply's id, which settle records once the refine step has advanced.
export function pendingReplies(comments) {
  const replies = unreadReplies(comments);
  return replies.length === 0 ? null : { id: replies.at(-1).id, note: repliesNote(replies) };
}

// The record settle posts once refinement was handed the replies up to `upto`.
export function readBody(upto) {
  return (
    `${READ_HEADING}\n\n` +
    `Refinement was given the owner's replies up to comment ${upto} as its direction. ` +
    "A plain reply the owner writes after this one sends the issue back to refinement once more.\n\n" +
    `<!-- pbi-replies-read upto=${upto} -->\n`
  );
}

// Posts the record. `run` is gh as askGh makes it; tests pass their own.
export function markRead(repository, issue, upto, run) {
  run(["api", "--method", "POST", `repos/${repository}/issues/${issue}/comments`, "-f", `body=${readBody(upto)}`]);
}
