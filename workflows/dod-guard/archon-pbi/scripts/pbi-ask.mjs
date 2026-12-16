// The nodes that put a question to the owner and record the answer: pbi-ask's
// own nodes, and the gate that pbi-step runs after refine-spec.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { waitOutOutage } from "../../archon-shared/scripts/network.mjs";
import { headed, issueTitle, postAnswer } from "./answers.mjs";
import { issueOf } from "./pbi-io.mjs";
import { questionsShown, recordAnswers, specGate } from "./questions.mjs";
import { oneLine } from "./route.mjs";
import { isSpecQuestion } from "./spec.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

// pbi-ask's first node. The wait nodes read node outputs, and a top-level
// input reaches only the environment. A spec question (questions.mjs) saves
// the issue's questions as they read now, for the loop that asks them one at
// a time.
// `shown` is what the owner reads for a single question: the question under
// the issue's title and a link to it (ask.mjs headed). `text` stays the
// question alone, which the answer comment quotes.
export function questionCommand({ repository, issue, question, dir }) {
  const text = String(question ?? "").trim();
  if (!text) {
    throw new Error(`pbi-ask for #${issue} was started without a question`);
  }
  if (!isSpecQuestion(text)) {
    const shown = headed({ repository, issue, title: issueTitle(repository, issue), question: text });
    return JSON.stringify({ kind: "question", text, shown, count: 0 });
  }
  // The loop shows each spec question under a heading of its own
  // (questions.mjs nextQuestion), so nothing is added to this text.
  const asked = questionsShown({ repository, issue: issueOf(issue), question: text, dir });
  return JSON.stringify({ ...asked, shown: asked.text });
}

// pbi-step's gate node, after refine-spec advanced a root. It never fails:
// Archon fails the step node that reads a failed node's output, and a read
// that failed is a stop for the resolver like any other.
export function gateCommand({ repository, issue, repo, dir }) {
  const number = issueOf(issue);
  try {
    return JSON.stringify(specGate({ repository, issue: number, cwd: repo, dir }));
  } catch (error) {
    const blocked = `the step that asks the owner's questions on #${number} failed: ${oneLine(error.message)}`;
    return JSON.stringify({ state: "blocked", blocked, problem: "" });
  }
}

// pbi-ask's record node: every answer on the issue in one comment, and the
// park comes off.
export function recordAnswersCommand({ repository, issue, question, dir }) {
  const out = recordAnswers({ repository, issue: issueOf(issue), question, dir });
  return { out: JSON.stringify(out), code: out.unparked ? 0 : 1 };
}

// pbi-ask's last node: the answer goes on the issue, and the park comes off.
// The owner's answer must reach the issue: two that an outage lost on
// 2026-12-14 were asked again. So each write here waits for the connection.
// postAnswer posts nothing twice, and an unpark that ran already changes nothing.
export function answerCommand({ repository, issue, question, answer }) {
  const number = issueOf(issue);
  waitOutOutage(() => postAnswer(repository, number, question, answer));
  const released = waitOutOutage(() => parkIssue({ action: "unpark", repository, issue: number }));
  const out = { answered: true, unparked: released.ok, problem: released.problem ?? "" };
  return { out: JSON.stringify(out), code: released.ok ? 0 : 1 };
}
