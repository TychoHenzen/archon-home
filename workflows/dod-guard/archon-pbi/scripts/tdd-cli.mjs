// The script nodes of the spec path's build (tdd.mjs says what it is). Each
// command runs git, gh, dotnet or Godot in the run's checkout, hands the
// results to tdd-state.mjs, tdd-checks.mjs, tdd-record.mjs and
// tdd-rerecord.mjs to judge, and prints JSON for its node's output_format.
//
// Every check leaves the checkout clean: a turn that passes is committed, and
// one that fails is thrown away. Settle would otherwise commit and push the
// leftovers as unfinished work, untested.
//
// This file is the command line, with the commands of the example loop and of
// its end. tdd-start.mjs starts a build and tdd-check.mjs checks a turn.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { git, pushed, someOf } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { checkCommand } from "./tdd-check.mjs";
import { readState, settled, statePath, writeState } from "./tdd-files.mjs";
import { startCommand } from "./tdd-start.mjs";
import { begin, briefFor, nextTurn, ROLE_NAMES } from "./tdd.mjs";

export { checkCommand, checkTurn } from "./tdd-check.mjs";

// The next turn, and its brief in a file of its own, so the role's session
// reads this turn's brief and never one it read before.
export function nextCommand({ dir, repo }) {
  const state = settled(dir, repo);
  const next = nextTurn(state);
  let brief = "";
  if (next.state === "run") {
    const head = git(repo, ["rev-parse", "HEAD"]);
    const turn = String(state.log.length + 1).padStart(3, "0");
    brief = join(dir, "turns", `${turn}-${ROLE_NAMES[next.role]}.md`);
    writeFileSync(brief, briefFor(state, { file: join(dir, `${next.id}.md`), head }));
    writeState(dir, begin(state, { base: head }));
  }
  return JSON.stringify({ role: "", id: "", name: "", blocked: "", ...next, brief });
}

// The example loop's until_bash: exit 0 once no turn is left to run.
function leftCommand({ dir }) {
  return { out: "", code: nextTurn(readState(dir)).state === "run" ? 1 : 0 };
}

// Runs after the loop however it ended, so a last turn that crashed is
// counted and its leftovers cleared here. Turns still left mean the loop
// stopped early (Archon failed an iteration, or max_iterations ran out).
// It always prints a state, since the step reads it on every spec build.
function statusCommand({ dir, repo }) {
  if (!existsSync(statePath(dir))) {
    return JSON.stringify({ state: "blocked", blocked: "The spec build never started; the start step says why." });
  }
  const next = nextTurn(settled(dir, repo));
  if (next.state === "run") {
    return JSON.stringify({
      state: "blocked",
      blocked: `The example loop stopped with the ${ROLE_NAMES[next.role]}'s turn on ${next.id} still to run; the run's log says why.`,
    });
  }
  return JSON.stringify({ state: next.state, blocked: next.blocked ?? "" });
}

const notFinished = (blocked, unblocksWhen) =>
  JSON.stringify({ outcome: "blocked", blocked, unblocks_when: unblocksWhen, summary: blocked });

// The finish of a build with every example closed: push it from a clean tree.
function pushBuild(repo, state) {
  const dirty = changedPaths(repo);
  if (dirty.length > 0) {
    return notFinished(
      `#${state.issue}'s build left uncommitted paths: ${someOf(dirty)}.`,
      "Someone reads the kept edits that the stop's report names, if any of them is wanted.",
    );
  }
  const head = pushed(repo, state.branch);
  const summary = `${state.branch} is pushed at ${head.slice(0, 8)} with every example covered.`;
  return JSON.stringify({ outcome: "ready", blocked: "", unblocks_when: "", summary });
}

// Checks every example is closed, the checkout is clean and origin holds its
// head. Like status, it always prints a result for the step to read.
//
// A queue never discards a stage's work (pbi-settle.mjs keepWork, #88), so a stop
// here leaves the checkout as it is: settle puts uncommitted paths on a kept/
// branch and publishes the branch's commits, as after the plain build. Only
// the example loop discards, and only a turn's own try or a red test that
// never went green.
function finishCommand({ dir, repo }) {
  if (!existsSync(statePath(dir))) {
    return notFinished("The spec build never started.", "The start step's message says what to fix.");
  }
  const state = readState(dir);
  const next = nextTurn(state);
  if (next.state !== "done") {
    const why = next.blocked || `#${state.issue}'s examples are not all built.`;
    return notFinished(why, "The example loop's verdicts say what to fix.");
  }
  try {
    return pushBuild(repo, state);
  } catch (error) {
    return notFinished(
      `#${state.issue}'s build could not finish: ${error.message}`,
      "Someone fixes what the message names, then the queue runs the build again.",
    );
  }
}

runCli({
  url: import.meta.url,
  name: "tdd-cli.mjs",
  commands: {
    start: startCommand,
    next: nextCommand,
    check: checkCommand,
    left: leftCommand,
    status: statusCommand,
    finish: finishCommand,
  },
});
