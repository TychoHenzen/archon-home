import {
  discoveriesOf,
  LABEL,
  listComments,
  refOf,
} from "../../archon-pbi/scripts/discoveries.mjs";
import { ghJson } from "../../archon-shared/scripts/backlog.mjs";

// The records of `found`, one issue's discoveries comments, that have no
// decision yet.
function undecided(issue, found) {
  return found
    .filter(({ data }) => data)
    .flatMap(({ commentId, data }) =>
      data.records.flatMap(({ title, where, evidence, effect, decision }, index) => {
        if (decision !== null) return [];
        const ref = refOf(issue, commentId, index);
        return [{ ref, issue, run: data.run, queue: data.queue ?? "", title, where, evidence, effect }];
      }),
    );
}

// The undecided records on every labelled issue, oldest issue first. An issue
// whose records are all decided is `settled`: it kept the label only because
// an earlier pass stopped before removing it. A record comment that does not
// parse is `damaged`, and its issue keeps the label so a person sees it.
export function gather(run, { repository }) {
  const args = ["issue", "list", "--repo", repository, "--label", LABEL, "--state", "all", "--limit", "200"];
  const listed = ghJson(run, [...args, "--json", "number"], `listing the issues labelled ${LABEL}`);
  const records = [];
  const settled = [];
  const damaged = [];
  for (const issue of listed.map(({ number }) => number).sort((a, b) => a - b)) {
    const found = listComments(run, repository, issue).map(discoveriesOf).filter(Boolean);
    const broken = found.filter(({ problem }) => problem);
    damaged.push(...broken.map(({ commentId, problem }) => `#${issue} comment ${commentId}: ${problem}`));
    const waiting = undecided(issue, found);
    records.push(...waiting);
    if (waiting.length === 0 && broken.length === 0) {
      settled.push(issue);
    }
  }
  return { records, settled, damaged };
}
