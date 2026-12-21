// Finds the follow-up that an earlier run filed for a result (#163), so that a
// run which stopped after the filing, whatever stopped it, files no second
// one. The follow-up carries its own mark (result-follow-up-mark.mjs), so the
// find never depends on a comment that the stopped run may not have posted.
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";
import { followUpOf } from "./result-follow-up.mjs";
import { filingMark, holdsMark } from "./result-follow-up-mark.mjs";

const PAGE = 100;

// One page of the repository's issues and pull requests, newest first.
// ASSUMPTION: this list reads GitHub's own records, so it shows an issue the
// moment it is created. A search does not: its index can lag by minutes, and
// a rerun right after a stop would file a second follow-up.
function pageOf(run, repository, page) {
  const query = `state=all&sort=created&direction=desc&per_page=${PAGE}&page=${page}`;
  return ghJson(run, ["api", `repos/${repository}/issues?${query}`], `listing ${repository}'s issues`);
}

const followsIssue = (body, issue) => followUpOf(body)?.follows.number === issue;

// A pull request, or an issue that merely quotes the mark, is no follow-up.
const isFiled = (item, { issue, mark }) =>
  item.pull_request === undefined && holdsMark(item.body, mark) && followsIssue(item.body, issue);

// Whether a page ends at or before the issue, or is the last: a follow-up is
// filed after the issue it follows, so none lies further back.
const isLast = (items, issue) => items.length < PAGE || items.at(-1).number <= issue;

// The number of the follow-up of `issue` that holds the words' mark, whether
// it is open or closed, or null when no run filed one.
export function findFiled(run, { repository, issue, words }) {
  const wanted = { issue, mark: filingMark({ issue, words }) };
  for (let page = 1; ; page += 1) {
    const items = pageOf(run, repository, page);
    const found = items.findLast((item) => isFiled(item, wanted));
    if (found !== undefined || isLast(items, issue)) {
      return found?.number ?? null;
    }
  }
}
