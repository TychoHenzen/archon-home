// Mutate a verified follow-up exactly once; record partial write failures.
import { listComments, postComment } from "../../archon-pbi/scripts/discoveries.mjs";
import { inStatus, linkedProject, replyLine } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { ASKED, SHOWN, oneLine } from "./texts.mjs";

const { trustedRecords } = await importDodGuard("lib", "comment-record.mjs");

function call(run, args, what) {
  const reply = run("gh", args);
  if (reply.status !== 0) {
    throw new Error(`${what} failed: ${replyLine(reply)}`);
  }
}

// A Project write that fails leaves the close standing: the issue is closed
// either way, and the problem says what a person should finish.
function setDone(run, { repository, issue }) {
  try {
    inStatus(run, { repository, issue, project: linkedProject(run, repository), name: "Done" });
    return "";
  } catch (error) {
    return `#${issue} was not set to Done on its Project: ${oneLine(error.message)}`;
  }
}

const hasRecord = (run, repository, issue, kind) =>
  trustedRecords(listComments(run, repository, issue), kind).length > 0;

export function closeOne(run, { repository, issue, text, scratch }) {
  if (!hasRecord(run, repository, issue, SHOWN)) {
    postComment(run, { repository, issue, body: text, scratch });
  }
  const close = ["api", "--method", "PATCH", `repos/${repository}/issues/${issue}`];
  call(run, [...close, "-f", "state=closed", "-f", "state_reason=completed"], `closing #${issue}`);
  return setDone(run, { repository, issue });
}

// The question goes first: it parks the issue, so a run that stops before the
// record lands finds the park next time and asks nothing twice. An issue the
// owner could not be asked about gets no record, so the next run asks again.
export function askOne(run, { repository, issue, ask, cwd, texts, scratch }) {
  const result = ask({ repository, issue, question: texts.question, cwd });
  if (!result.asked && !result.parked) {
    return { recorded: false, problem: result.problem };
  }
  // The question is out by now, so a record that cannot be posted is a problem
  // to report and not a reason to say nobody was asked.
  try {
    if (!hasRecord(run, repository, issue, ASKED)) {
      postComment(run, { repository, issue, body: texts.comment, scratch });
    }
  } catch (error) {
    const problem = `the owner was asked, but the record was not posted: ${oneLine(error.message)}`;
    return { recorded: false, problem: [result.problem, problem].filter(Boolean).join("; ") };
  }
  return { recorded: true, problem: result.problem };
}
