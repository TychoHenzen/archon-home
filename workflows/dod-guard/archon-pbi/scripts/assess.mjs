// The next-step choice for an In Progress root, made by script. A session used
// to read GitHub and apply commands/assess.md's eight rules on every step that
// did not start a stage directly; those rules are fixed reads of the branch,
// the pull request, its review, its threads and its checks, so a script
// applies them instead. A case the rules do not settle on what was read goes
// to that session (`by: "session"`): the owner's pending answer, which is free
// text, a failed read, two branches or pull requests, a mergeability GitHub has
// not worked out yet, or a plan-build issue with no structured record.
//
// It never declares `blocked` itself. assess.md's rule 8 blocks only when no
// rule holds or a read failed, and here every such case goes to the session,
// which costs less than the resolver a blocked step starts.
//
// This file is the command the step runs. assess-reads.mjs makes the GitHub
// reads and assess-rules.mjs applies the rules to them.

import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { waitingDirection } from "./directions.mjs";
import { oneLine } from "./route.mjs";
import { BUILDS } from "./spec.mjs";
import { undecided, decide } from "./assess-rules.mjs";
import { read, assessGh, sleep } from "./assess-reads.mjs";
export { decide } from "./assess-rules.mjs";
export { PULLS_QUERY, CHECKS_QUERY, read, assessGh } from "./assess-reads.mjs";

const REPOSITORY = /^[A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w.-]*$/u;
const ISSUE = /^[1-9]\d*$/u;

const namesARoot = ({ repository, issue, build }) =>
  REPOSITORY.test(repository) && ISSUE.test(String(issue)) && BUILDS.has(build);

export function assess(inputs, gh, wait) {
  const { repository, issue, build } = inputs;
  if (!namesARoot(inputs)) {
    throw new Error(`assess needs owner/name, an issue number and a build of plan, tdd or plain; got ${repository} ${issue} ${build}`);
  }
  // The owner's answer, the resolver's follow-up and the reason in the retry
  // note are free text that directs this step, which only the session can
  // follow, so nothing is read for them: a scripted pick could start a review
  // or a merge, which a script reads no direction for. The session's pick of
  // either is safe all the same: a merge with a direction waiting goes to the
  // session that follows it (complete.mjs), and a review leaves the answer and
  // the follow-up waiting for the next step that reads them (directions.mjs).
  const directed = waitingDirection(inputs);
  if (directed) {
    return undecided(directed);
  }
  const chose = inputs.chose ?? "";
  try {
    return decide(read({ repository, issue: Number(issue), build, chose }, gh, wait));
  } catch (error) {
    return undecided(`a GitHub read failed: ${oneLine(error.message, "no message")}`);
  }
}

runCli({
  url: import.meta.url,
  name: "assess.mjs",
  required: ["repository", "issue", "build"],
  commands: {
    read: (args) => JSON.stringify(assess(args, assessGh(), sleep)),
  },
});
