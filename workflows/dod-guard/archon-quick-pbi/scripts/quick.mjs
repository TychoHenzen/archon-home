// The quick-pbi workflow's script nodes. The interview and refinement loops
// each ask a person in rounds: round and settle keep the transcript and hold
// each loop to its round cap. The other commands join the stages: preflight
// before anyone is asked anything, file, target and park between them, and
// report at the end. Each prints JSON for its node's output_format.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { preflight } from "../../archon-goal-sdlc/scripts/goal.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { createdOf, fileStep, firstLine, linkedProject, pbiProblem } from "./filing.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readIfAny = (path) => (existsSync(path) ? readJson(path) : null);
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const transcriptOf = (dir, stage) => join(dir, `${stage}-rounds.md`);
const countOf = (dir, stage) => join(dir, `${stage}-rounds.json`);
const runProcess = (command, args) => spawnSync(command, args, { encoding: "utf8" });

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
    // Filing needs the Project, so nobody answers interview questions for a
    // run that could not file its issue.
    linkedProject(runProcess, repository);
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
// anyway, or ends with a `problem` in the file it owed, is blocked here,
// whatever the agent said.
export function settled({ stage, final, result, problem = "" }) {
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
  if (base.state === "done" && problem !== "") {
    return { ...base, state: "blocked", blocked: `the ${stage} finished, but ${problem}` };
  }
  return base;
}

// `pbi` is the PBI file the interview owes; refinement owes none.
function settleCommand({ stage, dir, final, result, pbi = "" }) {
  const problem = pbi === "" ? "" : pbiProblem(pbi);
  const verdict = settled({ stage, final: final === "true", result: JSON.parse(result), problem });
  writeJson(join(dir, `${stage}.json`), verdict);
  return JSON.stringify(verdict);
}

// The run's issue: the given one, or the interview's PBI filed in Backlog.
// A failure is the stage's verdict, not a crash, so the report can say why.
function fileCommand({ dir, repository, given = "" }) {
  let verdict;
  try {
    const interview = readIfAny(join(dir, "interview.json"));
    verdict = fileStep(runProcess, { dir, repository, given, interview });
  } catch (error) {
    const issue = readIfAny(createdOf(dir))?.issue ?? (given === "" ? null : Number(given));
    verdict = { state: "failed", issue, refine: false, url: "", reason: error.message };
  }
  writeJson(join(dir, "filing.json"), verdict);
  return JSON.stringify(verdict);
}

// The first front-half stage that did not finish, or null when the run's
// issue is ready to deliver. A given issue skips the interview. A stage with
// no file never settled: it failed or was cut off.
export function stoppedStage({ given = "", interview, filing, refine }) {
  if (given === "" && interview?.state !== "done") {
    return { stage: "interview", reason: interview?.blocked || "the interview did not settle" };
  }
  if (!["filed", "given"].includes(filing?.state)) {
    return { stage: "filing", reason: filing?.reason || "the filing did not finish" };
  }
  if (filing.refine && refine?.state !== "done") {
    return { stage: "refinement", reason: refine?.blocked || `refinement of #${filing.issue} did not finish` };
  }
  return null;
}

const issueOf = (given, filing) => filing?.issue ?? (given === "" ? null : Number(given));

// Delivery starts once the run's issue is ready: refined here, or given in
// Todo or a later Status.
export function deliveryTarget({ given, ...stages }) {
  const issue = issueOf(given, stages.filing);
  const stopped = stoppedStage({ given, ...stages });
  if (stopped) {
    return { deliver: false, issue, why: `${stopped.stage}: ${stopped.reason}` };
  }
  return { deliver: true, issue, why: stages.filing.refine ? `#${issue} is refined` : stages.filing.reason };
}

const stagesOf = (dir) => ({
  interview: readIfAny(join(dir, "interview.json")),
  filing: readIfAny(join(dir, "filing.json")),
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

// A refinement that reached Todo settles the park an earlier blocked
// refinement left on the issue, which would otherwise hold its delivery.
// ASSUMPTION: only a Backlog issue is refined, and only a refinement stop
// parks a Backlog issue, so this never lifts a hold that delivery set. A
// release that fails leaves the park in place, and the delivery's first step
// reports the hold, so it is not a crash.
function releaseCommand({ repository, issue }) {
  try {
    const released = parkIssue({ action: "unpark", repository, issue: Number(issue) });
    return JSON.stringify({ released: released.ok, problem: released.problem ?? "" });
  } catch (error) {
    return JSON.stringify({ released: false, problem: error.message });
  }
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
  const stopped = stoppedStage({ given, ...stages });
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
    issue: issueOf(given, stages.filing),
    url: issueState?.url ?? stages.filing?.url ?? "",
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
  const issue = issueOf(checked?.issue ?? "", stages.filing);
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
    file: fileCommand,
    target: targetCommand,
    park: parkCommand,
    release: releaseCommand,
    report: reportCommand,
  },
});
