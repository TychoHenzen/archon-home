// What the apply tests share: a fake GitHub holding the discoveries comments of
// issues 12 and 15, and the reads and calls the tests make on it.
import { readFileSync } from "node:fs";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { applyDecisions } from "../apply.mjs";
import { FILE, QUEUE } from "./decisions.mjs";
import { record, recordComment } from "./comments.mjs";
import { fakeGitHub } from "./github.mjs";

// `given.comments` adds to the discoveries comments of issues 12 and 15.
export function github(given = {}) {
  const comments = {
    12: [recordComment(100, 12, [record("A"), record("B")])],
    15: [recordComment(200, 15, [record("C"), record("E")])],
  };
  return fakeGitHub({ ...given, comments: { ...comments, ...given.comments } });
}

export const bodyOf = (gh) => {
  const create = gh.calls.find((call) => call.slice(1, 3).join(" ") === "issue create");
  return readFileSync(create[create.indexOf("--body-file") + 1], "utf8");
};
export const commentsOn = (gh, issue) => gh.posted.filter(({ endpoint }) => endpoint === `repos/o/r/issues/${issue}/comments`);
export const COMBINED = { labels: { 52: ["pbi-housekeeping"] }, housekeeping: { "o/r": [52] } };
export const COMBINED_40 = { labels: { 40: ["pbi-housekeeping"] }, housekeeping: { "o/r": [40] } };
export const apply = (t, gh, decisions, queue = QUEUE, runId = "d1") =>
  applyDecisions(gh.run, { repository: "o/r", queue, decisions, runId, scratch: scratch(t) });
// FILE's housekeeping record, tracked on the combined issue `issue` instead of filed.
export const trackedOn = (issue, comment = "- An item.") => ({
  ...FILE,
  ...{ outcome: "track", title: "", idea: "", context: "", questions: [], items: [] },
  issue,
  comment,
});
export const writes = (gh) => gh.calls.filter((call) => /create|PATCH|POST|edit/u.test(call.join(" "))).length;
