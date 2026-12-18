// The checks that run before apply writes anything: a tracked issue that is
// not open or is a combined housekeeping issue no queue builds, and a second
// housekeeping filing while a combined issue is open.
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { HOUSEKEEPING, targetOf } from "./decisions.mjs";

// An issue as the discoveries comment and the errors name it: bare in the
// product's repository, with its repository anywhere else.
const issueIn = (queue, target, issue) => (target === queue.repository ? `#${issue}` : `${target}#${issue}`);

// A record is tracked on an open issue. A combined housekeeping issue that was
// split or replaced is open but not built, so a comment there is never read
// (housekeeping.mjs): the record is filed in a new combined issue instead.
export function trackedProblems(run, { queue, decisions, combined }) {
  return decisions
    .filter(({ outcome }) => outcome === "track")
    .flatMap(({ key, issue, repository }) => {
      const target = targetOf(queue, repository);
      const name = issueIn(queue, target, issue);
      try {
        const args = ["issue", "view", String(issue), "--repo", target, "--json", "state,labels"];
        const { state, labels = [] } = ghJson(run, args, `reading ${name}`);
        if (state !== "OPEN") {
          return [`${key} is tracked by ${name}, which is not open`];
        }
        const combinedHere = labels.some(({ name: label }) => label === HOUSEKEEPING);
        const held = combinedHere && combined(target).held.some(({ number }) => number === issue);
        const why = "a combined housekeeping issue that was split or replaced, so no queue builds a comment there";
        return held ? [`${key} is tracked by ${name}, ${why}: file a new combined issue for it`] : [];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}

// While a repository's combined housekeeping issue is open and built, a run
// adds its housekeeping records there (trackOne), so a filing would be a
// second one. One that was split or replaced takes no record, so a filing is
// the only place for them. checkDecisions has already allowed at most one such
// filing per repository.
export function housekeepingProblems({ queue, decisions, combined }) {
  return decisions
    .filter(({ outcome, kind }) => outcome === "file" && kind === "housekeeping")
    .flatMap(({ key, repository }) => {
      const target = targetOf(queue, repository);
      try {
        const [open] = combined(target).open;
        if (open === undefined) {
          return [];
        }
        const is = `${issueIn(queue, target, open)} is open as the combined one`;
        const track = "track its records there with a comment that names each item";
        return [`${key} files a housekeeping issue while ${is}: ${track}`];
      } catch (error) {
        return [`${key}: ${error.message}`];
      }
    });
}
