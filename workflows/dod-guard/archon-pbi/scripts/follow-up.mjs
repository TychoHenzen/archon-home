// What the resolver said the next run should do on a root it holds until
// another issue closes. The hold comment says only what the root waits for,
// and it goes when the hold comes off, so the follow-up goes in a comment of
// its own beside it. The first step that works on the root after the hold
// comes off, whether reask or a person removed it, gets the follow-up as its
// direction, after any answer from the owner, because the owner's word
// outranks the workflow's. Settle marks the comment used once that step is
// recorded, so no later step follows it again (pending.mjs).
//
// The follow-up was written before the awaited issue closed, so the direction
// says so and tells the step to check it against GitHub first. As a plain
// order it would override what the step reads there, even once it is out of
// date.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { holdUntil } from "./ask.mjs";
import { postComment } from "./answers.mjs";
import { oneLine } from "./route.mjs";

const PARK = ["skills", "goal-sdlc", "scripts", "park.mjs"];
const { parkIssue } = await importDodGuard(...PARK);

const LABEL = "**Follow-up:**";
const MARKER = /<!-- pbi-follow-up state=(pending|used) on=(\S+) -->/u;
const marker = (state, on) => `<!-- pbi-follow-up state=${state} on=${on} -->`;

// The comment beside a wait's hold. `on` is issueRef's form, `#N` or
// `owner/name#N`.
export function followUpBody(on, followUp) {
  return `${[
    "## Follow-up for when the hold comes off",
    `The workflow holds this issue until ${on} closes. The first step that ` +
      "works on this issue after that gets this follow-up as its direction, " +
      "once, and checks it against GitHub first.",
    `${LABEL} ${oneLine(followUp)}`,
    marker("pending", on),
  ].join("\n\n")}\n`;
}

export const usedFollowUp = (body) =>
  body.replace(MARKER, (_, _state, on) => marker("used", on));

// The direction a step gets: when the follow-up was written, what to do
// with it, and then the follow-up itself.
export function followUpNote(issue, on, followUp) {
  return (
    `The workflow wrote this follow-up while #${issue} waited for ${on}, ` +
    `before ${on} closed, so parts of it may be out of date. Check each ` +
    "part against GitHub first, and drop any part that no longer applies. " +
    `The follow-up: ${followUp}`
  );
}

// The newest follow-up `login` posted on issue `issue`, as the direction a
// step reads, while no step has used it. A newer follow-up replaces an older
// one, used or not. `comments` is the issue's comment list, oldest first.
export function pendingFollowUp(comments, login, issue) {
  const last = comments
    .filter((comment) => comment.login === login && MARKER.test(comment.body))
    .at(-1);
  const [, state, on] = MARKER.exec(last?.body ?? "") ?? [];
  const from = last?.body.indexOf(LABEL) ?? -1;
  if (state !== "pending" || from === -1) {
    return null;
  }
  const end = last.body.search(MARKER);
  const followUp = oneLine(last.body.slice(from + LABEL.length, end));
  const note = followUpNote(issue, on, followUp);
  return followUp ? { id: last.id, note } : null;
}

const DEPS = { park: parkIssue, note: postComment };

// Holds the issue until `on` closes, asking no one (ask.mjs holdUntil), and
// posts `followUp` beside the hold when there is one. A failed post leaves
// the issue held, with the failure as the problem.
// ASSUMPTION: the follow-up is posted whenever the park call succeeds, even
// when an earlier park kept its place, because it is meant for whichever
// run next works on the issue, not for the hold comment.
export function holdWithFollowUp(wait, deps = DEPS) {
  const { repository, issue, on, reason, followUp = "" } = wait;
  const held = holdUntil({ repository, issue, on, reason }, deps);
  if (!held.ok || !oneLine(followUp)) {
    return held;
  }
  try {
    deps.note(repository, issue, followUpBody(on, followUp));
    return held;
  } catch (error) {
    const problem = "held, but the follow-up was not posted beside the hold";
    return { ...held, problem: `${problem}: ${oneLine(error.message)}` };
  }
}
