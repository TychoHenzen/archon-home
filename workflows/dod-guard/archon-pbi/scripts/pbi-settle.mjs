// The settle and act nodes of pbi-step: recording the step a stage ended,
// keeping what it left in the checkout, and carrying out the resolver's choice
// for a stop.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { asideOf } from "./aside.mjs";
import { askOwner } from "./ask.mjs";
import { issueOpen } from "./answers.mjs";
import { changedPaths, run } from "./checkout.mjs";
import { runProcess } from "./discoveries.mjs";
import { holdWithFollowUp } from "./follow-up.mjs";
import { holdIssue } from "./hold.mjs";
import { keepLeftovers } from "./kept.mjs";
import { runLimitStop, waitReason } from "./limit.mjs";
import { moveIssue, takesIssues } from "./move.mjs";
import { endStep } from "./open-step.mjs";
import { historyOf, readJson, writeJson } from "./pbi-io.mjs";
import { markFollowed, reroutesOf } from "./pbi-route.mjs";
import { settleMarks } from "./pending.mjs";
import { publishBranch, publishNote } from "./publish.mjs";
import { REROUTE_FILE, RESOLVED_FILE, reroutesLeft, resolution, resolvedOf } from "./resolve.mjs";
import { oneLine, ownersOf, settle, stageName } from "./route.mjs";
import { stepOf } from "./step.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

// settle's record of a step, which act reads (settleCommand, actCommand).
const SETTLED_FILE = "settled.json";

// A queue never discards a stage's work. A stage that stopped with edits in
// the checkout has them kept as a commit on a pushed kept/ branch, apart from
// the issue's branch, which keeps its tip: the next run redoes the cut-off
// task from the start of its step plan, and the pull request shows only
// finished tasks (kept.mjs, #88). The checkout is then clean. Every commit of
// the issue's branch that only the checkout holds goes to GitHub too
// (publish.mjs publishBranch), so the work outlives the run and the next
// switch to the branch finds it level with GitHub. A red test of the
// test-first build stays off the branch, on a kept/ branch of its own.
// Returns `kept`, the commit that saved the leftovers and the branch that
// holds it on GitHub, or null, and `published`, what publishBranch did, or
// null when the checkout is not on the issue's branch.
function keepWork(repo, step) {
  const dirty = changedPaths(repo).length > 0;
  const branch = run("git", ["branch", "--show-current"], repo);
  if (!branch.startsWith(`codex/${step.issue}-`)) {
    if (dirty) {
      throw new Error(
        `${step.owner} left uncommitted paths on ${branch || "a detached HEAD"}, not #${step.issue}'s branch`,
      );
    }
    return { kept: null, published: null };
  }
  // The leftovers go first: the kept commit sits on the stage's own commits,
  // so they reach GitHub with it even when the push of the branch fails.
  const kept = dirty ? keepLeftovers(repo, { issue: step.issue, owner: step.owner }) : null;
  const published = publishBranch(repo, { branch, issue: step.issue });
  return { kept, published };
}

// A step whose checkout stepped aside for another live run of the issue ran no
// stage and changed nothing, so it is no stop: nothing is recorded in the
// history, no stop is counted on the issue and nothing goes to the resolver
// (#267). The run ends at its next route (aside.mjs).
function steppedAside(dir, step) {
  const out = JSON.stringify({ decision: "none", step: { ...step, outcome: "aside" }, parked: false, published: "" });
  writeFileSync(join(dir, SETTLED_FILE), out);
  return { out, code: 0 };
}

// A step a provider limit cut off did not finish, so it stays out of the
// history, and Archon runs it again at the reset. Its leftovers are still
// kept, so the resumed stages start from a clean checkout, and its commits
// are on GitHub before Archon runs it again, as after any other stop.
//
// `decision` tells the next nodes what to do: "none" moves on, and "resolve"
// hands the stop to the resolve node, which sends it back, holds it, or asks
// the owner only for a permission, a secret or a forbidden action.
//
// The joined step comes from the file `--step` names, and the settled record
// also goes to SETTLED_FILE beside the history, where act reads it. Both
// outgrow a Windows command line (32,767 characters) once a stage stops with
// a long report.
//
// Once the stage's leftovers are kept the checkout holds nothing of the step,
// so its record goes, and a resumed run finds no unfinished step (open-step.mjs).
export function settleCommand({ step: stepFile, queue, history, repository, repo }) {
  const dir = dirname(history);
  rmSync(join(dir, RESOLVED_FILE), { force: true });
  rmSync(join(dir, SETTLED_FILE), { force: true });
  const joined = readJson(stepFile);
  const step = stepOf(joined);
  if (asideOf(dir, step.issue)) {
    return steppedAside(dir, step);
  }
  const { kept, published } = keepWork(repo, step);
  endStep(dir);
  const limit = runLimitStop();
  // `published` says in the run's log where the branch's local commits went.
  const pushed = published ? publishNote(published) : "";
  const print = (fields, code = 0) => {
    const out = JSON.stringify({ decision: "none", step, parked: false, published: pushed, ...fields });
    writeFileSync(join(dir, SETTLED_FILE), out);
    return { out, code };
  };
  if (limit) {
    const leftovers = kept ? `; its leftovers are kept as ${kept.sha} on ${kept.branch}` : "";
    return print({ waiting: `${waitReason(limit)}${leftovers}` });
  }
  const past = historyOf(history);
  const decision = settle(step, past, kept);
  writeJson(history, [...past, step]);
  markFollowed(dir, joined.pick?.rerouted);
  const used = settleMarks({ repository, pick: joined.pick, step });
  if (!decision.park) {
    return print({ problem: used });
  }
  // Every stop goes to the resolver, a stage's own question included: a
  // skill written for a person asks at judgment calls the workflow must make
  // itself. The resolver is told how many reroutes this run has left for the
  // root, so with none left it holds or waits instead.
  const { blocked, unblocks_when: unblocksWhen } = decision;
  const stage = `${step.owner} (${stageName(step.owner)})`;
  // ASSUMPTION: a string, so the resolver's prompt shows "0" rather than
  // whatever Archon renders for an integer zero.
  const left = String(reroutesLeft(reroutesOf(dirname(history)), step.issue, step.owner));
  const stop = { issue: step.issue, stage, note: step.note, owners: ownersOf(queue).join(", "), reroutes_left: left };
  return print({
    decision: "resolve",
    blocked,
    unblocks_when: unblocksWhen,
    summary: step.summary,
    question: step.question,
    ...stop,
    problem: used,
  });
}

// The resolver's move, done: the root is filed where its fix belongs and
// closed here, and any hold on it comes off. A move that could not file or
// close the issue holds it quietly with why, and the next run tries again.
function moveRoot({ repository, issue, to, reason, dir }) {
  try {
    const moved = moveIssue(runProcess, { repository, issue, to, reason, scratch: dir });
    const released = parkIssue({ action: "unpark", repository, issue });
    const problems = [...moved.problems, released.ok ? "" : `the hold stayed on #${issue}: ${released.problem}`];
    return { moved: moved.filed, problem: problems.filter(Boolean).join("; ") };
  } catch (error) {
    const failed = `The move to ${to}, where its fix belongs, failed: ${oneLine(error.message)}`;
    return { moved: "", failed, problem: oneLine(error.message) };
  }
}

// pbi-step's act node: the resolver's choice, checked (resolve.mjs). A reroute
// waits for the next route; a wait holds the root, asking no one, until the
// issue it names closes; a move files the root in the repository its fix
// belongs in and closes it here; a hold parks it quietly for the next run;
// only the resolver's own ask puts a question to the owner. A resolver that
// failed left no answer file, and the root is held. The stop is the record
// settle left in SETTLED_FILE. `parks` stands in for ask.mjs's GitHub calls
// in a test, its `isOpen` for the read of whether a wait's issue is open;
// Archon's act node passes none.
export function actCommand({ queue, repository, dir, repo }, parks) {
  const stop = readJson(join(dir, SETTLED_FILE));
  const reroutes = reroutesOf(dir);
  const answer = join(dir, RESOLVED_FILE);
  const resolved = resolvedOf(existsSync(answer) ? readFileSync(answer, "utf8") : null);
  const isOpen = (ref) => (parks?.isOpen ?? issueOpen)(repository, ref);
  const takes = (to) => takesIssues(runProcess, to);
  const { issue } = stop;
  const decided = { queue, repository, issue, decision: stop, resolved, reroutes, isOpen, takesIssues: takes };
  const chosen = resolution(decided);
  const acted = { rerouted: false, owner: "", parked: false, asked: false, waits_on: "", moved_to: "", problem: "" };
  if (chosen.reroute) {
    writeJson(join(dir, REROUTE_FILE), [...reroutes, chosen.reroute]);
    return { out: JSON.stringify({ ...acted, rerouted: true, owner: chosen.reroute.owner }), code: 0 };
  }
  if (chosen.wait) {
    const held = holdWithFollowUp({ ...decided, ...chosen.wait }, parks);
    const out = { ...acted, parked: held.ok, waits_on: chosen.wait.on, problem: held.problem ?? "" };
    return { out: JSON.stringify(out), code: held.ok ? 0 : 1 };
  }
  const moved = chosen.move ? moveRoot({ repository, issue: stop.issue, ...chosen.move, dir }) : null;
  if (moved?.moved) {
    return { out: JSON.stringify({ ...acted, moved_to: moved.moved, problem: moved.problem }), code: 0 };
  }
  const reason = moved ? moved.failed : chosen.hold?.reason;
  if (reason) {
    const held = holdIssue({ repository, issue: stop.issue, reason }, parks);
    const problem = [chosen.problem, moved?.problem ?? "", held.problem ?? ""].filter(Boolean).join("; ");
    return { out: JSON.stringify({ ...acted, parked: held.ok, problem }), code: held.ok ? 0 : 1 };
  }
  const asked = askOwner({ repository, issue: stop.issue, question: chosen.ask, cwd: repo }, parks);
  const problem = [chosen.problem, asked.problem].filter(Boolean).join("; ");
  const out = { ...acted, parked: asked.parked, asked: asked.asked, problem };
  return { out: JSON.stringify(out), code: asked.parked ? 0 : 1 };
}
