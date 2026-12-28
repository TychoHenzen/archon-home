// The directions that wait on an issue for the next step that works on it:
// the owner's answer to a question the workflow asked (ask.mjs), the
// follow-up the resolver left beside a hold that waited for another issue
// (follow-up.mjs), the reason of a quiet hold that the workflow released to
// try again (retry.mjs), and, for a refine step alone, the owner's plain
// replies that no refinement has read (reply.mjs). Route reads them for a
// route that runs a stage, and settle marks them used once that step is
// recorded, so no later step follows them again. Only a direction that the
// step's stage read is marked: a review leaves the owner's answer and the
// follow-up waiting for the next step that reads them (directions.mjs).

import { isNotFound } from "../../archon-shared/scripts/gh-read.mjs";
import { askGh, issueComments, markUsed, pendingAnswer, usedBody } from "./answers.mjs";
import { reads } from "./directions.mjs";
import { pendingFollowUp, usedFollowUp } from "./follow-up.mjs";
import { markRead, pendingReplies } from "./reply.mjs";
import { pendingRetry, usedRetry } from "./retry.mjs";
import { oneLine } from "./route.mjs";

const gh = askGh();

// All four, from one read of the issue's comments. `run` is gh as askGh
// makes it; tests pass their own.
export function readPending(repository, issue, run = gh) {
  const login = run(["api", "user", "--jq", ".login"]).trim();
  const comments = issueComments(repository, issue, run);
  return {
    answer: pendingAnswer(comments, login),
    followUp: pendingFollowUp(comments, login, issue),
    retry: pendingRetry(comments, login, issue),
    replies: pendingReplies(comments),
  };
}

// The routes that run a stage on the root. Only they carry the directions,
// so a route that stops leaves them for the queue that takes the root next.
export const STAGE_ACTIONS = new Set(["refine", "next-ticket", "assess"]);
const NOTHING = Object.freeze({ answer: null, followUp: null, retry: null, replies: null });

// The directions for a route whose action is `action`, as `read` reads them.
// Only a refine step is given the owner's replies: a reply after the build has
// started neither stops nor restarts it (#86), so the build stages and assess
// leave the replies unread for the next refinement.
// A 404 seconds after the snapshot read the issue means it went or GitHub
// erred (write-off, 2026-12-07), so `stop` leaves the root in its queue for
// the next run, as a low budget does. Any other failed read still throws.
export function pendingFor(action, issue, read) {
  if (!STAGE_ACTIONS.has(action)) {
    return NOTHING;
  }
  try {
    const directions = read();
    return action === "refine" ? directions : { ...directions, replies: null };
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
    const said = oneLine(error.message);
    return {
      stop:
        `GitHub answered 404 for #${issue}'s comments just after the ` +
        `snapshot read the issue (${said}), so this run leaves it and the ` +
        "next run reads it again",
    };
  }
}

// The stage's note and the ids of the comments it follows. The owner's
// answer comes first, because the owner's word outranks the workflow's, then
// the owner's replies, then the follow-up, then the reason in the retry
// note, then `own`, this run's own direction. `replies` is the id of the
// newest reply the note carries.
export function noteOf({ answer, followUp, retry = null, replies = null }, own) {
  const note = [answer?.note, replies?.note, followUp?.note, retry?.note, own].filter(Boolean).join(" ");
  return {
    note,
    answer: answer?.id ?? 0,
    follow_up: followUp?.id ?? 0,
    retry_note: retry?.id ?? 0,
    replies: replies?.id ?? 0,
  };
}

// The note of a review's planner: the reason in the retry note, then `own`.
// The owner's answer and the follow-up stay out of it, since the questions
// the planner writes go to the review's judges, who must not see an owner's
// conclusion, and both wait for a stage that follows them (directions.mjs).
export function reviewNoteOf({ retry = null }, own) {
  if (!retry) return own || "";
  const context = "Review prep checked the GitHub head and existing reviews before creating the brief. " +
    "Use the brief and diff for planning. Leave live GitHub checks and posting to the workflow. " +
    "Treat the previous hold as background only. " + retry.reason;
  return [context, own].filter(Boolean).join(" ");
}

const MARKS = [
  ["answer", usedBody, "the owner's answer"],
  ["follow_up", usedFollowUp, "the follow-up beside the issue's hold"],
  ["retry_note", usedRetry, "the reason in the issue's Trying again note"],
];
const STAYS = "stays marked pending, so the next step reads it again";

// Records that refinement was handed the owner's replies, once the refine
// step that carried them has advanced (the replies up to `pick.replies`). A
// step that blocked, or closed the issue, leaves them unread, so the next
// refinement reads them again. Returns what stays unread, or "". `run` is the
// tests' gh.
export function repliesRead(repository, pick, step, run = gh) {
  if (!pick?.replies || step.owner !== "refine" || step.outcome !== "advanced") {
    return "";
  }
  try {
    markRead(repository, pick.issue, pick.replies, run);
    return "";
  } catch (error) {
    return `the owner's replies stay unread, so the next refinement reads them again: ${error.message.trim()}`;
  }
}

// Marks used each comment `pick` names, as noteOf gave its ids, that the
// stage `pick.owner` read (directions.mjs): a comment it did not read stays
// pending for the next step that does. Returns what stays pending because
// marking failed, or "". `run` is the tests' gh.
export function followed(repository, pick, run) {
  return MARKS.filter(([key]) => pick?.[key] && reads(pick.owner, key))
    .map(([key, used, what]) => {
      try {
        markUsed(repository, pick[key], used, run);
        return "";
      } catch (error) {
        return `${what} ${STAYS}: ${error.message.trim()}`;
      }
    })
    .filter(Boolean)
    .join("; ");
}

// What settling `pick` leaves unmarked: the comments it followed and the
// owner's replies it carried, as one line, or "". `step` is the stage's own
// result, and `run` is the tests' gh.
export function settleMarks({ repository, pick, step, run }) {
  return [
    followed(repository, pick, run),
    repliesRead(repository, pick, step, run),
  ]
    .filter(Boolean)
    .join("; ");
}
