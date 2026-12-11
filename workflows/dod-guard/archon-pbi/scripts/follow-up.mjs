// What the resolver said the next run should do on a root it holds until
// another issue closes. The hold comment says only what the root waits for,
// and it goes when the hold comes off, so the follow-up goes in a comment of
// its own beside it. The first step that works on the root after the hold
// comes off, whether reask or a person removed it, gets the follow-up as its
// direction, after any answer from the owner, because the owner's word
// outranks the workflow's. Settle marks the comment used once that step is
// recorded, so no later step follows it again.
//
// The follow-up was written before the awaited issue closed, so the direction
// says so and tells the step to check it against GitHub first. As a plain
// order it would override what the step reads there, even once it is out of
// date.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { askGh, holdUntil, issueComments, pendingAnswer, postComment } from "./ask.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const LABEL = "**Follow-up:**";
const MARKER = /<!-- pbi-follow-up state=(pending|used) on=(\S+) -->/u;
const marker = (state, on) => `<!-- pbi-follow-up state=${state} on=${on} -->`;

// The comment beside a wait's hold. `on` is issueRef's form, `#N` or
// `owner/name#N`.
export function followUpBody(on, followUp) {
  return `${[
    "## Follow-up for when the hold comes off",
    `The workflow holds this issue until ${on} closes. The first step that works on this issue after that ` +
      "gets this follow-up as its direction, once, and checks it against GitHub first.",
    `${LABEL} ${oneLine(followUp)}`,
    marker("pending", on),
  ].join("\n\n")}\n`;
}

export const usedFollowUp = (body) => body.replace(MARKER, (_, _state, on) => marker("used", on));

// The direction a step gets: when the follow-up was written, what to do
// with it, and then the follow-up itself.
export function followUpNote(issue, on, followUp) {
  return (
    `The workflow wrote this follow-up while #${issue} waited for ${on}, before ${on} closed, ` +
    "so parts of it may be out of date. Check each part against GitHub first, and drop any part " +
    `that no longer applies. The follow-up: ${followUp}`
  );
}

// The newest follow-up `login` posted on issue `issue`, as the direction a
// step reads, while no step has used it. A newer follow-up replaces an older
// one, used or not. `comments` is the issue's comment list, oldest first.
export function pendingFollowUp(comments, login, issue) {
  const last = comments.filter((comment) => comment.login === login && MARKER.test(comment.body)).at(-1);
  const [, state, on] = MARKER.exec(last?.body ?? "") ?? [];
  const from = last?.body.indexOf(LABEL) ?? -1;
  if (state !== "pending" || from === -1) {
    return null;
  }
  const followUp = oneLine(last.body.slice(from + LABEL.length, last.body.search(MARKER)));
  return followUp ? { id: last.id, note: followUpNote(issue, on, followUp) } : null;
}

const gh = askGh();

// The owner's pending answer and the resolver's pending follow-up, from one
// read of the issue's comments. `run` is gh as askGh makes it; tests pass
// their own.
export function readPending(repository, issue, run = gh) {
  const login = run(["api", "user", "--jq", ".login"]).trim();
  const comments = issueComments(repository, issue, run);
  return { answer: pendingAnswer(comments, login), followUp: pendingFollowUp(comments, login, issue) };
}

const DEPS = { park: parkIssue, note: postComment };

// Holds the issue until `on` closes, asking no one (ask.mjs holdUntil), and
// posts `followUp` beside the hold when there is one. A failed post leaves
// the issue held, with the failure as the problem.
// ASSUMPTION: the follow-up is posted whenever the park call succeeds, even
// when an earlier park kept its place, because it is meant for whichever
// run next works on the issue, not for the hold comment.
export function holdWithFollowUp({ repository, issue, on, reason, followUp = "" }, deps = DEPS) {
  const held = holdUntil({ repository, issue, on, reason }, deps);
  if (!held.ok || !oneLine(followUp)) {
    return held;
  }
  try {
    deps.note(repository, issue, followUpBody(on, followUp));
    return held;
  } catch (error) {
    return { ...held, problem: `held, but the follow-up was not posted beside the hold: ${oneLine(error.message)}` };
  }
}
