// Select only live open follow-ups; read exact prerequisites and owner holds.
import { listComments } from "../../archon-pbi/scripts/discoveries.mjs";
import { referenceOf } from "../../archon-pbi/scripts/result-follow-up.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { isNetworkFailure } from "../../archon-shared/scripts/network.mjs";
import { ASKED, oneLine } from "./texts.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");
const { parkedRecords } = await importDodGuard("lib", "parked-record.mjs");

const DAY_MS = 86_400_000;

// The follow-up's Project roots: open issues whose body is a follow-up
// (result-follow-up.mjs), oldest first.
export const followUpGroups = ({ groups }) =>
  groups
    .filter((group) => group.followUp && group.issueState === "open" && group.projectStatus !== "Done"
      && group.kind !== "complete")
    .sort((a, b) => a.rootIssueNumber - b.rootIssueNumber);

// Whole days from the followed issue's closing to `now`.
export const daysSince = (closedAt, now) => Math.max(0, Math.floor((now - Date.parse(closedAt)) / DAY_MS));

// Why a follow-up is not due, or null when it is. `followed` is the issue it
// follows and `comments` the follow-up's own comments.
function waitingReason({ number, followed, comments, reference }) {
  if (followed.state !== "CLOSED") {
    return `#${number} waits for ${reference} to close`;
  }
  if (trustedRecords(comments, ASKED).length > 0) {
    return `#${number} already asked the owner`;
  }
  if (parkedRecords(comments).length > 0) {
    return `#${number} is held on a question to the owner`;
  }
  return null;
}

// One read of the issue a follow-up follows and of the follow-up's comments.
function readFollowUp(run, { repository, number, follows, reference }) {
  const target = follows.repository ?? repository;
  const view = ["issue", "view", String(follows.number), "--repo", target, "--json", "state,closedAt"];
  const followed = ghJson(run, view, `reading ${reference}, which #${number} follows`);
  return { target, followed, comments: listComments(run, repository, number) };
}

// readFollowUp, or why it failed. A read that fails says something about this
// follow-up alone, such as a followed issue that does not exist. A lost
// connection says nothing about it, so that is thrown for unlessOffline.
function tryRead(run, args) {
  try {
    return readFollowUp(run, args);
  } catch (error) {
    if (isNetworkFailure(error)) {
      throw error;
    }
    return { failure: `#${args.number} cannot be checked, since ${oneLine(error.message)}` };
  }
}

// The follow-ups that are due and why the others are not, from one read of
// the Project's groups and one read of each follow-up's followed issue and
// comments. `run` is the gh runner, `now` the time in milliseconds. A
// follow-up whose reads fail is not due and says why, so it never stops the
// others.
export function gather(run, { repository, classified, now = Date.now() }) {
  const due = [];
  const waiting = [];
  for (const group of followUpGroups(classified)) {
    const number = group.rootIssueNumber;
    const { follows, line, command } = group.followUp;
    const reference = referenceOf(follows);
    const read = tryRead(run, { repository, number, follows, reference });
    const { target, followed, comments } = read;
    const reason = read.failure ?? waitingReason({ number, followed, comments, reference });
    if (reason !== null) {
      waiting.push(reason);
      continue;
    }
    const days = daysSince(followed.closedAt, now);
    const { closedAt } = followed;
    due.push({ issue: number, follows: reference, followedIn: target, closedAt, days, line, command });
  }
  return { due, waiting };
}
