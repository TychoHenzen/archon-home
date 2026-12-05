// The owner's one checkpoint on the spec path (spec.mjs). pbi-step's approval
// node runs after refine-spec wrote a spec: a spec the owner already
// approved goes to Todo; any other spec puts one question to the owner
// through pbi-ask. A chore has nothing for the owner to approve, so it goes
// to Todo once it has acceptance criteria for the plain build to deliver.
// pbi-ask shows the examples as the issue holds them when the owner reads the
// question, and its decide node turns the owner's choice into either an
// approval record and Todo, or a revise note for refine-spec. Either way the
// issue is unparked, so a queue takes it again.
import { ghJson, inStatus, linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { askOwner, postAnswer, postComment } from "./ask.mjs";
import { listComments, runProcess } from "./discoveries.mjs";
import { EPIC_LABEL, wasSplit } from "./epic.mjs";
import { oneLine } from "./route.mjs";
import {
  approvalQuestion,
  approvalRecord,
  approved,
  CHORE,
  criteriaOf,
  examplesHash,
  examplesOf,
  specKind,
} from "./spec.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

function readIssue(repository, issue) {
  const { body, labels } = ghJson(runProcess, ["api", `repos/${repository}/issues/${issue}`], `reading #${issue}`);
  return {
    body: String(body ?? ""),
    labels: (labels ?? []).map((label) => String(label?.name ?? label)),
    comments: listComments(runProcess, repository, issue),
  };
}

function toTodo(repository, issue) {
  inStatus(runProcess, { repository, issue, project: linkedProject(runProcess, repository), name: "Todo" });
}

const DEPS = {
  read: readIssue,
  todo: toTodo,
  ask: askOwner,
  comment: postComment,
  answer: postAnswer,
  park: parkIssue,
};

const problemOf = (error) => oneLine(error?.message ?? error);

// `state` says what the step node records: "ready" (in Todo), "asked" (the
// issue is parked on the question), "split" (an epic refine-spec split, left
// where it is for its new issues to hold) or "blocked" (with why). A blocked
// approval goes to the resolver like any other stop. An epic that was not
// split is blocked here, because this step is the only one that moves a spec
// to Todo.
export function specApproval({ repository, issue, cwd }, deps = DEPS) {
  const blocked = (why) => ({ state: "blocked", blocked: why, problem: "" });
  const read = deps.read(repository, issue);
  if (wasSplit(read.comments)) {
    return { state: "split", blocked: "", problem: "" };
  }
  if ((read.labels ?? []).includes(EPIC_LABEL)) {
    return blocked(`#${issue} is labelled ${EPIC_LABEL}, but refine-spec did not split it, so it cannot go to Todo`);
  }
  const kind = specKind(read.body);
  if (kind === null) {
    return blocked(`refine-spec reported #${issue} refined, but its body has no archon:spec marker`);
  }
  if (criteriaOf(read.body).length === 0) {
    return blocked(`refine-spec reported #${issue} refined, but its body has no checkbox under ## Acceptance criteria`);
  }
  const toTodo = () => {
    try {
      deps.todo(repository, issue);
      return { state: "ready", blocked: "", problem: "" };
    } catch (error) {
      return blocked(`#${issue}'s spec is ready, but its Status could not be set to Todo: ${problemOf(error)}`);
    }
  };
  if (kind === CHORE) {
    return toTodo();
  }
  if (examplesOf(read.body) === "") {
    return blocked(`refine-spec reported #${issue} refined, but its body has no ## Examples section`);
  }
  if (approved(read)) {
    return toTodo();
  }
  const asked = deps.ask({ repository, issue, question: approvalQuestion(issue), cwd });
  if (!asked.parked) {
    return blocked(`the owner's approval of #${issue}'s examples could not be asked: ${asked.problem}`);
  }
  return { state: "asked", blocked: "", problem: asked.problem };
}

// pbi-ask's question node, for an approval question: the examples the owner
// approves are the ones the issue holds as the question is shown, and their
// hash is what an approval records.
export function approvalShown({ repository, issue, question }, deps = DEPS) {
  const { body } = deps.read(repository, issue);
  const examples = examplesOf(body);
  if (examples === "") {
    throw new Error(`#${issue} has no ## Examples section to approve`);
  }
  return {
    text: `${question}\n\n${examples}`,
    hash: examplesHash(body),
    options: [
      { id: "approve", label: "Approve", does: "Record the approval and move the issue to Todo for the build queue" },
      { id: "revise", label: "Revise", does: "Send the examples back to refinement with what you write in the box, and see them again" },
    ],
  };
}

// `answer` is the multi_select wait's output: {"decisions": [...], "text"}.
// ASSUMPTION: only "approve" chosen alone approves. Both, neither, or text
// without a choice send the examples back, so an unclear answer never starts
// a build.
export function choiceOf(answer) {
  let parsed = {};
  try {
    parsed = JSON.parse(String(answer ?? ""));
  } catch {
    parsed = {};
  }
  const decisions = Array.isArray(parsed?.decisions) ? parsed.decisions.map(String) : [];
  const text = String(parsed?.text ?? "").trim();
  const approve = decisions.length === 1 && decisions[0] === "approve";
  return { approve, text };
}

// ASSUMPTION: a revise with no words still goes back to refine-spec, which
// checks every example against its source and the issue's comments, and the
// owner is asked once more. Any hold would be released by reask anyway, and
// both the CLI and BeeHAIve's console send words with the choice.
const REVISE_UNSAID =
  "The owner chose revise without saying what to change. Check every example against its source and the issue's comments, and fix those that do not match.";

// The issue's body as the owner's choice lands, so the record can name each
// example shown (spec.mjs approvalRecord). A failed read gives the record the
// section's hash alone, which holds while the section is unchanged.
function bodyNow(repository, issue, deps, problems) {
  try {
    return deps.read(repository, issue).body;
  } catch (error) {
    problems.push(`the approval names the examples as a whole only, because #${issue} could not be read: ${problemOf(error)}`);
    return null;
  }
}

// pbi-ask's decide node. An approval records the hash shown, and each
// example's while the body still holds them, and moves the issue to Todo;
// the owner's words, if any, go on as a pending answer the build follows. A
// revise posts the owner's words as the pending answer refine-spec follows.
// The park comes off only once the record is written, so a failed write
// leaves the issue parked for reask to ask again.
export function decideApproval({ repository, issue, question, hash, answer }, deps = DEPS) {
  const { approve, text } = choiceOf(answer);
  const out = { approved: approve, answered: true, unparked: false, problem: "" };
  const problems = [];
  if (approve) {
    deps.comment(repository, issue, approvalRecord(hash, bodyNow(repository, issue, deps, problems)));
    try {
      deps.todo(repository, issue);
    } catch (error) {
      problems.push(`the approval is recorded, but #${issue} stays out of Todo: ${problemOf(error)}`);
    }
    if (text) {
      try {
        deps.answer(repository, issue, question, text);
      } catch (error) {
        problems.push(`the approval is recorded, but the owner's words did not reach the issue: ${problemOf(error)}`);
      }
    }
  } else {
    deps.answer(repository, issue, question, text || REVISE_UNSAID);
  }
  const released = deps.park({ action: "unpark", repository, issue });
  if (!released.ok) {
    problems.push(released.problem ?? "the park stayed on");
  }
  return { ...out, unparked: released.ok, problem: problems.join("; ") };
}
