// The quick-pbi workflow's script nodes. The interview and refinement loops
// each ask a person in rounds: round and settle keep the transcript and hold
// each loop to its round cap. The other commands join the stages: preflight
// before anyone is asked anything, captured, target and park between them,
// and report at the end. Each prints JSON for its node's output_format.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { preflight } from "../../archon-goal-sdlc/scripts/goal.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { dodGuardPath, importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readIfAny = (path) => (existsSync(path) ? readJson(path) : null);
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const transcriptOf = (dir, stage) => join(dir, `${stage}-rounds.md`);
const countOf = (dir, stage) => join(dir, `${stage}-rounds.json`);
const firstLine = (text) =>
  String(text ?? "")
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

// add-backlog-idea stops when the repository has no single linked Project.
// Checking first means nobody answers interview questions for a run that
// cannot file its issue.
function linkedProjectProblem(repository) {
  const script = dodGuardPath("skills", "complete-pr", "scripts", "linked-project.mjs");
  const read = spawnSync(process.execPath, [script, `--repository=${repository}`], { encoding: "utf8" });
  if (read.status === 0) {
    return "";
  }
  return `${repository} has no single linked GitHub Project: ${firstLine(read.stdout) || firstLine(read.stderr)}`;
}

const preflightOf = (dir) => join(dir, "preflight.json");

// `dir` is the run's $ARTIFACTS_DIR; `issue` is the workflow's issue input.
// The result, or the problem that stopped it, is also written to
// quick-pbi/preflight.json: the report reads that file, because a failed
// node's output cannot be referenced.
function preflightCommand({ dir, issue = "" }) {
  if (issue !== "" && !/^[1-9]\d*$/u.test(issue)) {
    throw new Error(`--input issue must be an issue number, not ${issue}`);
  }
  const own = join(dir, "quick-pbi");
  mkdirSync(own, { recursive: true });
  try {
    const { repository } = preflight({ dir });
    const problem = linkedProjectProblem(repository);
    if (problem) {
      throw new Error(problem);
    }
    writeJson(preflightOf(own), { repository, issue, problem: "" });
    return JSON.stringify({ repository, issue });
  } catch (error) {
    writeJson(preflightOf(own), { repository: "", issue, problem: error.message });
    throw error;
  }
}

// Waits that were answered each grant one more loop pass, so the loop's own
// max_iterations does not bound the rounds. This does: once `cap` answers are
// in, the pass is final and may not ask again. A previous pass asked when its
// questions arrive here; the person answered, possibly with nothing.
export function nextRound({ answers, asked, cap }) {
  const answered = asked.trim() !== "";
  const count = answered ? answers + 1 : answers;
  return { answered, answers: count, final: count >= cap };
}

export function roundEntry(number, asked, answer) {
  const reply = answer.trim() === "" ? "(the person sent an empty reply)" : answer.trim();
  return `## Round ${number}\n\n### Questions\n\n${asked.trim()}\n\n### Answer\n\n${reply}\n\n`;
}

// The previous pass's questions and the person's reply arrive as this pass's
// --asked and --answer; both are empty on the first pass.
function roundCommand({ stage, cap, dir, asked = "", answer = "" }) {
  mkdirSync(dir, { recursive: true });
  const answers = readIfAny(countOf(dir, stage))?.answers ?? 0;
  const next = nextRound({ answers, asked, cap: Number(cap) });
  if (next.answered) {
    appendFileSync(transcriptOf(dir, stage), roundEntry(next.answers, asked, answer));
    writeJson(countOf(dir, stage), { answers: next.answers });
  }
  const transcript = existsSync(transcriptOf(dir, stage)) ? transcriptOf(dir, stage) : "";
  return JSON.stringify({ answers: next.answers, final: next.final, transcript });
}

// A pass may return questions only while it is allowed to ask. One that asks
// anyway, or ends without the file it owed, is blocked here, whatever the
// agent said.
export function settled({ stage, final, result, produced }) {
  const base = { questions: "", blocked: "", unblocks_when: "", ...result };
  if (base.state === "questions" && base.questions.trim() === "") {
    return { ...base, state: "blocked", blocked: `the ${stage} declared questions but wrote none` };
  }
  if (base.state === "questions" && final) {
    return {
      ...base,
      state: "blocked",
      questions: "",
      blocked: `the ${stage} still had questions after its last answer round: ${firstLine(base.questions)}`,
      unblocks_when: base.unblocks_when || "the owner settles those questions and runs quick-pbi again",
    };
  }
  if (base.state === "done" && produced === false) {
    return { ...base, state: "blocked", blocked: `the ${stage} finished without writing its result file` };
  }
  return base;
}

function settleCommand({ stage, dir, final, result, requires = "" }) {
  const produced = requires === "" ? undefined : existsSync(requires) && statSync(requires).size > 0;
  const verdict = settled({ stage, final: final === "true", result: JSON.parse(result), produced });
  writeJson(join(dir, `${stage}.json`), verdict);
  return JSON.stringify(verdict);
}

// One cycle delivers one PBI. The interview settles one intent, so a capture
// that files several issues, or leaves text that fits none, disagrees with the
// contract, and only a person can say which is right.
export function captureVerdict({ issues, remainder }) {
  if (issues.length === 1 && remainder.trim() === "") {
    return { state: "one", issue: issues[0].number, reason: `captured as #${issues[0].number}` };
  }
  const filed = issues.map(({ number }) => `#${number}`).join(", ") || "no issue";
  const rest = remainder.trim() === "" ? "" : `; text that fits no feature: ${firstLine(remainder)}`;
  return { state: issues.length === 0 ? "failed" : "split", issue: null, reason: `capture filed ${filed}${rest}` };
}

function capturedCommand({ dir, result }) {
  const parsed = JSON.parse(result);
  const verdict = { ...captureVerdict(parsed), issues: parsed.issues };
  writeJson(join(dir, "capture.json"), verdict);
  return JSON.stringify(verdict);
}

// The first front-half stage that did not finish, or null when the request is
// a refined issue. A stage with no file never settled: it failed or was cut off.
export function stoppedStage({ interview, capture, refine }) {
  if (interview?.state !== "done") {
    return { stage: "interview", reason: interview?.blocked || "the interview did not settle" };
  }
  if (capture?.state !== "one") {
    return { stage: "capture", reason: capture?.reason || "the capture did not finish" };
  }
  if (refine?.state !== "done") {
    return { stage: "refinement", reason: refine?.blocked || `refinement of #${capture.issue} did not finish` };
  }
  return null;
}

// Delivery starts from the issue the run was given, or from the one the
// capture filed once refinement made it ready.
export function deliveryTarget({ given, ...stages }) {
  if (given !== "") {
    return { deliver: true, issue: Number(given), why: `delivering the given issue #${given}` };
  }
  const stopped = stoppedStage(stages);
  if (stopped) {
    return { deliver: false, issue: stages.capture?.issue ?? null, why: `${stopped.stage}: ${stopped.reason}` };
  }
  return { deliver: true, issue: stages.capture.issue, why: `#${stages.capture.issue} is refined` };
}

const stagesOf = (dir) => ({
  interview: readIfAny(join(dir, "interview.json")),
  capture: readIfAny(join(dir, "capture.json")),
  refine: readIfAny(join(dir, "refine.json")),
});

function targetCommand({ dir, given = "" }) {
  return JSON.stringify(deliveryTarget({ given, ...stagesOf(dir) }));
}

// A refinement that stopped after its answer round leaves the issue in
// Backlog. Parking it keeps goal-sdlc from refining it again unattended
// before the owner has read why it stopped.
function parkCommand({ dir, repository, issue }) {
  const refine = readJson(join(dir, "refine.json"));
  const parked = parkIssue({
    action: "park",
    repository,
    issue: Number(issue),
    blocked: firstLine(refine.blocked) || `quick-pbi refinement of #${issue} stopped`,
    unblocksWhen:
      firstLine(refine.unblocks_when) || "the owner settles the refinement; delete this comment to release it",
  });
  return { out: JSON.stringify({ parked: parked.ok, problem: parked.problem ?? "" }), code: parked.ok ? 0 : 1 };
}

// Where the run ended and why. complete-pr closes the issue as completed only
// after its guarded merge, so that state is the delivery's proof. `checked` is
// preflight's record, absent when preflight stopped before writing it.
export function summary({ checked, stages, steps, issueState }) {
  const given = checked?.issue ?? "";
  if (!checked?.repository) {
    return {
      delivered: false,
      ended: "preflight",
      reason: checked?.problem || "preflight stopped before it checked the repository",
      issue: given === "" ? null : Number(given),
      url: "",
      steps,
    };
  }
  const delivered = issueState?.state === "CLOSED" && issueState?.stateReason === "COMPLETED";
  const stopped = given === "" ? stoppedStage(stages) : null;
  const last = steps.at(-1);
  let ended = { stage: "delivery", reason: last ? `${last.owner} ${last.outcome}: ${last.blocked || last.summary}` : "no step ran" };
  if (stopped) {
    ended = stopped;
  } else if (delivered) {
    ended = { stage: "merged", reason: `#${issueState.number} is closed as completed` };
  }
  return {
    delivered,
    ended: ended.stage,
    reason: ended.reason,
    issue: given === "" ? (stages.capture?.issue ?? null) : Number(given),
    url: issueState?.url ?? "",
    steps,
  };
}

function issueStateOf(repository, issue) {
  const raw = execFileSync(
    "gh",
    ["issue", "view", String(issue), "--repo", repository, "--json", "number,url,state,stateReason"],
    { encoding: "utf8" },
  );
  return JSON.parse(raw);
}

function reportCommand({ dir, history }) {
  const checked = readIfAny(preflightOf(dir));
  const stages = stagesOf(dir);
  const given = checked?.issue ?? "";
  const issue = given === "" ? stages.capture?.issue : Number(given);
  const repository = checked?.repository ?? "";
  return JSON.stringify(
    summary({
      checked,
      stages,
      steps: readIfAny(history) ?? [],
      issueState: repository && issue ? issueStateOf(repository, issue) : null,
    }),
  );
}

runCli({
  url: import.meta.url,
  name: "quick.mjs",
  commands: {
    preflight: preflightCommand,
    round: roundCommand,
    settle: settleCommand,
    captured: capturedCommand,
    target: targetCommand,
    park: parkCommand,
    report: reportCommand,
  },
});
