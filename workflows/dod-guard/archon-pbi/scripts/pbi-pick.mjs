// The pbi queues' pick node: the choice of the one root a run takes.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { countOption } from "../../archon-shared/scripts/cli.mjs";
import { availableMb, headroomMb } from "../../archon-shared/scripts/memory.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { PICK_MS, stoppedLate, timeoutFor } from "./deadline.mjs";
import { idleAlert } from "./idle.mjs";
import { writeJson } from "./pbi-io.mjs";
import { choose } from "./pick-choice.mjs";
import { provePicked } from "./pick-checks.mjs";
import { flowOf } from "./spec.mjs";
import { ownersOf } from "./route.mjs";
import { runId } from "./runs.mjs";

// --todo-limit belongs to the refine queue alone and --merge-limit to the
// build queue alone, and each must pass its own: the workflow input holds the
// one default. `name` is the option, and `owner` the queue it belongs to.
function queueLimit(options, name, owner) {
  if (options.queue === owner) {
    return countOption(options[name], name);
  }
  if (options[name] !== undefined) {
    const not = `not the ${options.queue} queue's`;
    throw new Error(`--${name} is the ${owner} queue's alone, ${not}`);
  }
  return null;
}

// Asks the machine how much memory is left and saves the answer to
// memory.json. Outside a run it fails first, so no PowerShell starts (#142).
function saveMemory(dir, at, deadline) {
  runId();
  const headroom = headroomMb({ timeout: timeoutFor(deadline) });
  timeoutFor(deadline);
  mkdirSync(dir, { recursive: true });
  const saved = { at, headroomMb: headroom, availableMb: availableMb() };
  writeJson(join(dir, "memory.json"), saved);
  return headroom;
}

// The choice is also written to pick.json for close, which runs even when
// this node fails and so cannot read its output.
// --flow is the queue's `flow` input: "spec" reads spec bodies as spec.mjs says.
// A picked root whose run cannot push or review (provePicked) fails the node
// before pick.json is written, so close reports a run that chose no root and
// holds nothing, as it did when preflight made those checks.
// pick.json keeps the pick's time `at` for idle.mjs. memory.json holds the
// RAM and page file left when the pick started (`headroomMb`, null when the
// machine did not say) and the RAM available then (`availableMb`). It is
// written first, so the folder of a pick that then timed out still says how
// short the machine was.
// The pick's own limit (deadline.mjs) counts from the start of this process,
// as close as it can get to the start of the node, whose timeout Archon counts.
export function pickCommand(options, seams = {}) {
  const { queue, workflow, repository, dir, registry, "pick-only": pickOnly = "false", flow = "plan" } = options;
  ownersOf(queue);
  const todoLimit = queueLimit(options, "todo-limit", "refine");
  const mergeLimit = queueLimit(options, "merge-limit", "build");
  const at = new Date().toISOString();
  const deadline = Date.now() + PICK_MS;
  const tick = { queue, workflow, repository, dir, pickOnly };
  const rules = { todoLimit, mergeLimit, flow: flowOf(flow), deadline };
  // A connection lost during the pick ends the tick busy, and reask then skips
  // the tick too (`offline`). The next tick waits for it in its preflight.
  let picked;
  try {
    tick.memoryMb = (seams.memory ?? saveMemory)(dir, at, deadline);
    const take = () => {
      const chosen = (seams.choose ?? choose)({ ...tick, ...rules }, { status: seams.status });
      (seams.provePicked ?? provePicked)(chosen, { queue, registry, deadline }, seams);
      return chosen;
    };
    picked = unlessOffline(take, (reason) => ({ state: "busy", issue: null, reason, offline: true }));
  } catch (error) {
    const late = stoppedLate(error, deadline);
    if (!late) throw error;
    picked = { state: "busy", issue: null, reason: late.message };
  }
  writeJson(join(dir, "pick.json"), { queue, repository, ...picked, at });
  if (pickOnly !== "true") {
    warnIdle({ queue, workflow, repository, picked, cwd: process.cwd() });
  }
  return JSON.stringify(shownOf(picked));
}

// `waiting` is for idle.mjs, and `ranOut`, `offline` and `changed` for reask,
// which read them from pick.json. `unchangedSince` names the saved snapshot a
// fire that found nothing read. None of them belongs in the node's output.
const FILE_ONLY = ["waiting", "ranOut", "offline", "changed", "unchangedSince"];
const shownOf = (picked) => Object.fromEntries(Object.entries(picked).filter(([key]) => !FILE_ONLY.includes(key)));

// Tells the owner when the queue has held ready work back for hours
// (idle.mjs). The alert is beside the pick, never part of it: a tick whose
// alert could not start still reports its pick, and the next tick tries again.
function warnIdle(tick) {
  try {
    const message = idleAlert(tick);
    if (message) {
      process.stderr.write(`pick started pbi-queue-alert: ${message}\n`);
    }
  } catch (error) {
    process.stderr.write(`pick could not start pbi-queue-alert: ${String(error?.message ?? error).trim()}\n`);
  }
}
