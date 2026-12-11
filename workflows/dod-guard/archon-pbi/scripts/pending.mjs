// The directions that wait on an issue for the next step that works on it:
// the owner's answer to a question the workflow asked (ask.mjs), and the
// follow-up the resolver left beside a hold that waited for another issue
// (follow-up.mjs). Route reads them for a route that runs a stage, and
// settle marks them used once that step is recorded, so no later step
// follows them again.

import { isNotFound } from "../../archon-shared/scripts/gh-read.mjs";
import {
  askGh,
  issueComments,
  markUsed,
  pendingAnswer,
  usedBody,
} from "./ask.mjs";
import { pendingFollowUp, usedFollowUp } from "./follow-up.mjs";
import { oneLine } from "./route.mjs";

const gh = askGh();

// Both, from one read of the issue's comments. `run` is gh as askGh makes
// it; tests pass their own.
export function readPending(repository, issue, run = gh) {
  const login = run(["api", "user", "--jq", ".login"]).trim();
  const comments = issueComments(repository, issue, run);
  return {
    answer: pendingAnswer(comments, login),
    followUp: pendingFollowUp(comments, login, issue),
  };
}

// The routes that run a stage on the root. Only they carry the directions,
// so a route that stops leaves them for the queue that takes the root next.
const STAGE_ACTIONS = new Set(["refine", "next-ticket", "assess"]);
const NOTHING = Object.freeze({ answer: null, followUp: null });

// The directions for a route whose action is `action`, as `read` reads them.
// A 404 seconds after the snapshot read the issue means it went or GitHub
// erred (write-off, 2026-12-07), so `stop` leaves the root in its queue for
// the next run, as a low budget does. Any other failed read still throws.
export function pendingFor(action, issue, read) {
  if (!STAGE_ACTIONS.has(action)) {
    return NOTHING;
  }
  try {
    return read();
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
// the follow-up, then `own`, this run's own direction.
export function noteOf({ answer, followUp }, own) {
  const note = [answer?.note, followUp?.note, own].filter(Boolean).join(" ");
  return { note, answer: answer?.id ?? 0, follow_up: followUp?.id ?? 0 };
}

const MARKS = [
  ["answer", usedBody, "the owner's answer"],
  ["follow_up", usedFollowUp, "the follow-up beside the issue's hold"],
];
const STAYS = "stays marked pending, so the next step reads it again";

// Marks used each comment `pick` names, as noteOf gave its ids. Returns what
// stays pending, or "". `run` is the tests' gh.
export function followed(repository, pick, run) {
  return MARKS.filter(([key]) => pick?.[key])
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
