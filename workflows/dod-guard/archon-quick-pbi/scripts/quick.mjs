// The quick-pbi workflow's script nodes. The interview and refinement loops
// each ask a person in rounds: round and settle keep the transcript and hold
// each loop to its round cap. The other commands join the stages: preflight
// before anyone is asked anything, file, park and release between them, and
// report at the end. Each prints JSON for its node's output_format.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { holdIssue } from "../../archon-pbi/scripts/hold.mjs";
import { preflight } from "../../archon-pbi/scripts/pick-checks.mjs";
import { readQueue } from "../../archon-pbi/scripts/queue.mjs";
import { oneLine, queueOf } from "../../archon-pbi/scripts/route.mjs";
import { flowOf } from "../../archon-pbi/scripts/spec.mjs";
import { firstLine, linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { createdOf, fileStep, pbiProblem, refineFlowOf } from "./filing.mjs";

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
// node's output cannot be referenced. The run interviews, files and refines,
// and pushes nothing, so it checks what the refine queue checks: a repository
// the run's token can read, a worktree of its own and a clean checkout. It
// also records the repository's refine flow, which decides whether the run
// refines the issue itself or leaves it to the spec refine queue.
function preflightCommand({ dir, issue = "" }) {
  if (issue !== "" && !/^[1-9]\d*$/u.test(issue)) {
    throw new Error(`--input issue must be an issue number, not ${issue}`);
  }
  const own = join(dir, "quick-pbi");
  mkdirSync(own, { recursive: true });
  try {
    const { repository } = preflight({ dir, queue: "refine" });
    // Filing needs the Project, so nobody answers interview questions for a
    // run that could not file its issue.
    linkedProject(runProcess, repository);
    const flow = refineFlowOf(repository);
    writeJson(preflightOf(own), { repository, issue, flow, problem: "" });
    return JSON.stringify({ repository, issue, flow });
  } catch (error) {
    writeJson(preflightOf(own), { repository: "", issue, flow: "", problem: error.message });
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

// The previous pass's questions and the person's reply arrive in the files
// named by --asked-file and --answer-file, never on the command line: either
// can outgrow Windows's limit of 32,767 characters, and the questions are not
// bounded before settle. Both files are empty on the first pass. A file that
// is named but missing is an error, not an empty reply.
function roundCommand({ stage, cap, dir, "asked-file": askedFile = "", "answer-file": answerFile = "" }) {
  const textOf = (path) => (path === "" ? "" : readFileSync(path, "utf8"));
  const asked = textOf(askedFile);
  const answer = textOf(answerFile);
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
    return {
      ...base,
      state: "blocked",
      blocked: `The ${stage} said it had questions for you but did not write any, so there is nothing to answer.`,
    };
  }
  if (base.state === "questions" && final) {
    return {
      ...base,
      state: "blocked",
      questions: "",
      blocked: `The ${stage} still had questions after its last round of answers: ${firstLine(base.questions)}`,
      unblocks_when: base.unblocks_when || "You settle those questions on the issue and run quick-pbi again.",
    };
  }
  if (base.state === "done" && problem !== "") {
    return { ...base, state: "blocked", blocked: `The ${stage} finished, but ${problem}.` };
  }
  return base;
}

// `pbi` is the PBI file the interview owes; refinement owes none. `result`
// names the file that holds the session's output, which the settle node
// writes to the run's folder: a long one outgrows a Windows command line.
function settleCommand({ stage, dir, final, result, pbi = "" }) {
  const problem = pbi === "" ? "" : pbiProblem(pbi);
  const verdict = settled({ stage, final: final === "true", result: readJson(result), problem });
  writeJson(join(dir, `${stage}.json`), verdict);
  return JSON.stringify(verdict);
}

// The run's issue: the given one, or the interview's PBI filed in Backlog.
// A failure is the stage's verdict, not a crash, so the report can say why.
function fileCommand({ dir, repository, given = "", flow = "" }) {
  let verdict;
  try {
    const interview = readIfAny(join(dir, "interview.json"));
    verdict = fileStep(runProcess, { dir, repository, given, interview, flow: flowOf(flow) });
  } catch (error) {
    const issue = readIfAny(createdOf(dir))?.issue ?? (given === "" ? null : Number(given));
    verdict = { state: "failed", issue, refine: false, url: "", reason: error.message };
  }
  writeJson(join(dir, "filing.json"), verdict);
  return JSON.stringify(verdict);
}

// How the run ended before its handoff, or null when the run's issue is
// ready to hand to the queues: the first stage that did not finish, or
// `closed` when refinement closed the issue as done, a duplicate or obsolete.
// A given issue skips the interview. A stage with no file never settled: it
// failed or was cut off.
export function endedEarly({ given = "", interview, filing, refine }) {
  if (given === "" && interview?.state !== "done") {
    return { ended: "interview", reason: interview?.blocked || "the interview did not settle" };
  }
  if (!["filed", "given"].includes(filing?.state)) {
    return { ended: "filing", reason: filing?.reason || "the filing did not finish" };
  }
  if (!filing.refine || refine?.state === "done") {
    return null;
  }
  if (refine?.state === "closed") {
    return { ended: "closed", reason: `#${filing.issue} was closed by refinement: ${firstLine(refine.summary)}` };
  }
  return { ended: "refinement", reason: refine?.blocked || `refinement of #${filing.issue} did not finish` };
}

const issueOf = (given, filing) => filing?.issue ?? (given === "" ? null : Number(given));

const stagesOf = (dir) => ({
  interview: readIfAny(join(dir, "interview.json")),
  filing: readIfAny(join(dir, "filing.json")),
  refine: readIfAny(join(dir, "refine.json")),
});

// A refinement that stopped after its answer round leaves the issue in
// Backlog, held quietly as the queues hold a stop no stage could remove: the
// build queue's next run releases it once, so the refine queue tries it
// again, and a second stop leaves it held. The owner is asked nothing.
export function refineHold(issue, { blocked = "" }) {
  return `refining #${issue} stopped after its answer round: ${oneLine(blocked) || "it gave no reason"}`;
}

function parkCommand({ dir, repository, issue }) {
  const reason = refineHold(issue, readJson(join(dir, "refine.json")));
  const held = holdIssue({ repository, issue: Number(issue), reason });
  return { out: JSON.stringify({ parked: held.ok, problem: held.problem ?? "" }), code: held.ok ? 0 : 1 };
}

// A refinement that reached Todo settles the park an earlier blocked
// refinement left on the issue, which would otherwise keep the build queue
// from taking it. ASSUMPTION: only a Backlog issue is refined, and only a
// refinement stop parks a Backlog issue, so this never lifts a hold that
// delivery set. A release that fails leaves the park in place, and the report
// reads the issue as held, so it is not a crash.
function releaseCommand({ repository, issue }) {
  try {
    const released = parkIssue({ action: "unpark", repository, issue: Number(issue) });
    return JSON.stringify({ released: released.ok, problem: released.problem ?? "" });
  } catch (error) {
    return JSON.stringify({ released: false, problem: error.message });
  }
}

const DELIVERY = new Set(["build", "merge"]);

// Whether the queues hold the issue where the run hands it over: the build or
// merge queue, or in a spec repository the refine queue, which writes the
// spec and asks the owner to approve its examples before any build.
const handedOver = (flow, at) => DELIVERY.has(at) || (flow === "spec" && at === "refine");

// What the queues would say about the issue now, in the report's words.
function handoffReason(issue, { at, why }, flow) {
  if (DELIVERY.has(at)) {
    return `#${issue} waits for the ${at} queue: ${why}`;
  }
  if (at === "refine" && flow === "spec") {
    return `#${issue} waits for the refine queue, which writes its spec and asks you to approve its examples: ${why}`;
  }
  if (at === "refine") {
    return `#${issue} still waits for refinement, so the refine queue takes it: ${why}`;
  }
  if (at === "held") {
    return `#${issue} is held, so no queue takes it: ${why}`;
  }
  if (at === "done") {
    return `#${issue} is complete`;
  }
  return `#${issue} is in no queue: ${why}`;
}

// Where the run ended and why. The run hands its issue to the queues, so it
// succeeded when the queue it hands over to holds the issue as the queues
// read GitHub: the build or merge queue, or the refine queue in a spec
// repository. `checked` is preflight's record, absent when preflight stopped
// before writing it; `place` is where the queues put the issue, read only
// once every stage finished.
export function summary({ checked, stages, place }) {
  const given = checked?.issue ?? "";
  const issue = issueOf(given, stages.filing);
  const url = stages.filing?.url ?? "";
  if (!checked?.repository) {
    const reason = checked?.problem || "preflight stopped before it checked the repository";
    return { queued: false, ended: "preflight", reason, issue: given === "" ? null : Number(given), url };
  }
  const early = endedEarly({ given, ...stages });
  if (early) {
    return { queued: false, ended: early.ended, reason: early.reason, issue, url };
  }
  const queued = handedOver(checked.flow, place.at);
  return { queued, ended: queued ? "queued" : "handoff", reason: handoffReason(issue, place, checked.flow), issue, url };
}

// The issue's place as the queues decide it, from the same snapshot,
// classifier and merge readiness. ASSUMPTION: the build queue's read applies
// no closure plan, so the report writes nothing on GitHub.
function placeOf(repository, dir, issue) {
  const { classified, verdicts } = readQueue({ queue: "build", repository, dir, only: issue });
  const group = classified.groups.find((candidate) => candidate.rootIssueNumber === issue);
  if (!group) {
    const unread = classified.missingEvidence.join("; ");
    return { at: "none", why: unread || "it is not a root issue on the Project" };
  }
  const why = verdicts.get(issue)?.reason ?? (group.reasons.join("; ") || group.status);
  return { at: queueOf(group, verdicts.get(issue)?.ready === true), why };
}

function reportCommand({ dir }) {
  const checked = readIfAny(preflightOf(dir));
  const stages = stagesOf(dir);
  const given = checked?.issue ?? "";
  const ready = checked?.repository && endedEarly({ given, ...stages }) === null;
  const place = ready ? placeOf(checked.repository, dir, issueOf(given, stages.filing)) : null;
  return JSON.stringify(summary({ checked, stages, place }));
}

runCli({
  url: import.meta.url,
  name: "quick.mjs",
  commands: {
    preflight: preflightCommand,
    round: roundCommand,
    settle: settleCommand,
    file: fileCommand,
    park: parkCommand,
    release: releaseCommand,
    report: reportCommand,
  },
});
