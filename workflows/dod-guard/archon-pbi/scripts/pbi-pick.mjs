// The pbi queues' preflight and pick nodes: the checks a run makes before it
// takes a root, and the choice of the one root it takes.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { countOption, flagOption } from "../../archon-shared/scripts/cli.mjs";
import { pinnedRoot } from "../../archon-shared/scripts/dod-guard.mjs";
import { unlessShort } from "../../archon-shared/scripts/gh-budget.mjs";
import { availableMb, headroomMb, memoryShortfall } from "../../archon-shared/scripts/memory.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { unlessChanged } from "../../archon-shared/scripts/project-changed.mjs";
import { checkoutReady, repositoryReady, run } from "./checkout.mjs";
import { PICK_MS, unlessLate } from "./deadline.mjs";
import { idleAlert } from "./idle.mjs";
import { writeJson } from "./pbi-io.mjs";
import { pickQueue } from "./pick-queue.mjs";
import { pushProblem } from "./repository.mjs";
import { mergeGate, ownersOf, pickRoot, refineGate } from "./route.mjs";
import { busyWith, heldElsewhere, liveRuns, SilentStatus } from "./runs.mjs";
import { flowOf } from "./spec.mjs";

// review-pr scans with quality-guard, so a missing or disabled one would stop
// the first review after every earlier stage had already spent.
export function guardProblem(plugins) {
  const guard = plugins.find((plugin) => String(plugin.id).startsWith("quality-guard@"));
  if (!guard) {
    return "claude plugin list shows no quality-guard@ entry; review-pr cannot scan";
  }
  return guard.enabled ? "" : `quality-guard is disabled; run: claude plugin enable ${guard.id}`;
}

// Every tick runs this, and most ticks pick nothing, so it holds only the
// local checks and the one read that names the repository. What only a run
// that holds a root needs is proved once pick has picked one (provePicked).
// `dir` is the run's $ARTIFACTS_DIR. A tick that `inPlace` has no worktree to
// check.
export function preflight({ dir, queue, inPlace = false }) {
  ownersOf(queue);
  const repository = inPlace ? repositoryReady() : checkoutReady();
  mkdirSync(join(dir, "pbi"), { recursive: true });
  return { repository };
}

// The queues' preflight node: the checks above, after the node's pin step,
// and `dod_guard`, the dod-guard export that step took for this run, which
// every session of the run reads. quick-pbi, which the owner starts by hand,
// runs preflight alone and reads the owner's checkout. `--in-place=true` is
// a tick's, which has no worktree.
export function queuePreflight(args) {
  const dodGuard = pinnedRoot();
  const inPlace = flagOption(args["in-place"] ?? "false", "--in-place");
  return { ...preflight({ ...args, inPlace }), dod_guard: dodGuard };
}

const pluginListing = (repo) => run("claude", ["plugin", "list", "--json"], repo);

// The build and merge queues push and review, so a run of theirs that holds
// a root proves push access and saves the plugin list review-prep reads, at
// `registry`, before its first step. The push probe is a network call and
// the listing starts the Claude CLI, so a tick that picked nothing runs
// neither, and neither does a pick-only run, which runs no step. The refine
// queue edits only issues. `probe` and `listing` are the tests' seams.
export function provePicked({ state }, { queue, registry }, seams = {}) {
  if (state !== "picked" || queue === "refine") {
    return;
  }
  if (!registry) {
    throw new Error(`the ${queue} queue's pick needs --registry, the file the plugin list is saved to`);
  }
  const problem = accessProblem(registry, seams);
  if (problem) {
    throw new Error(problem);
  }
}

// Why this run cannot push or review, or "": the push probe first, and then
// the plugin list, which is saved at `registry` whatever it holds.
function accessProblem(registry, { probe = pushProblem, listing = pluginListing }) {
  const repo = process.cwd();
  const refused = probe(repo);
  if (refused) {
    return refused;
  }
  const listed = listing(repo);
  writeFileSync(registry, `${listed}\n`);
  return guardProblem(JSON.parse(listed));
}

// This run's id, which Archon gives every node as WORKFLOW_ID.
function runId() {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error(
      "WORKFLOW_ID is not set; Archon sets it for every node of a run",
    );
  }
  return self;
}

// Why another live run of `workflow` keeps this one from taking work, or ""
// when none does. A status command that ended without printing anything
// (SilentStatus) is busy too, so the tick takes nothing and the next one asks
// again; any other failure of it fails the run. `status` is the tests' seam.
export function busyReason(workflow, status = liveRuns) {
  let runs;
  try {
    runs = status(process.cwd());
  } catch (error) {
    if (error instanceof SilentStatus) {
      return `${error.message}, so this tick cannot tell whether ${workflow} is already running and waits for the next one`;
    }
    throw error;
  }
  const busy = busyWith(runs, workflow, runId());
  return busy.length === 0 ? "" : `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})`;
}

// What pick reports from the queue it read. While `todoLimit` Todo roots or
// more are ready for the build queue (route.mjs refineGate), the refine queue
// refines only what a root in flight waits for, and otherwise goes idle; a
// pick-only run says so too rather than name a root. The build queue starts
// no Todo root while `mergeLimit` roots or more wait for the merge queue
// (route.mjs mergeGate), but still resumes its other work. The merge queue
// has no gate. `held` is heldElsewhere's map.
export function pickFrom(queue, { classified, verdicts, held, preview, todoLimit = null, mergeLimit = null }) {
  const gates = {
    refine: () => refineGate(classified, todoLimit),
    build: () => mergeGate(classified, verdicts, mergeLimit),
  };
  const wait = gates[queue]?.() ?? "";
  const picked = pickRoot(queue, classified, verdicts, held, wait);
  const taken = preview ? "preview" : "picked";
  return { state: picked.issue === null ? "idle" : taken, ...picked };
}

// A run's one pick takes one root. It goes idle when another run of the same
// queue is live, or when pickFrom takes none; `workflow` is the queue's
// workflow name and WORKFLOW_ID this run's id, which Archon gives every node.
// With --pick-only=true it says which root it would take and changes nothing
// on GitHub, so the merge queue does not apply the closure plan either. A
// machine with too little RAM and page file left (`memoryMb`, memory.mjs) is
// busy as well, before any read starts: the next tick picks.
export function choose(options, { status } = {}) {
  const { workflow, pickOnly, memoryMb } = options;
  const busy = busyReason(workflow, status) || memoryShortfall(memoryMb);
  if (busy) {
    return { state: "busy", issue: null, reason: busy };
  }
  return pickRead({ ...options, preview: pickOnly === "true" });
}

// The pick's read of the Project, and the root it takes from it. A tick
// GitHub's API budget cannot pay for is busy, and so is one whose read runs
// past the pick's own limit, `deadline` (deadline.mjs): the next tick picks.
// `ranOut` says when that limit passed, and reask then skips the tick too.
// A read that found the Project changed under it (project-changed.mjs) is
// busy as well: nothing is chosen from a short or long list, and `changed`
// makes reask skip the tick, so the next tick reads the Project once.
// The read itself is pick-queue.mjs pickQueue's, which reads the whole
// Project only when GitHub changed since the repository's last snapshot or
// the queue has work. `held` is the tests' seam, and `seams` are pickQueue's.
export function pickRead(
  { queue, repository, dir, preview, todoLimit, mergeLimit, flow, deadline },
  { held = heldElsewhere, ...seams } = {},
) {
  const busy = (reason) => ({ state: "busy", issue: null, reason });
  const changed = (reason) => ({ ...busy(reason), changed: true });
  const late = (error) => {
    const ranOut = new Date(error.deadline).toISOString();
    return { ...busy(error.message), ranOut };
  };
  const decide = ({ classified, verdicts }) => {
    const seen = { classified, verdicts, held: held(process.cwd()), preview };
    return pickFrom(queue, { ...seen, todoLimit, mergeLimit });
  };
  const picked = () => {
    const query = { queue, repository, dir, apply: !preview, flow, deadline, decide };
    return pickQueue(query, seams);
  };
  const read = () => unlessShort(picked, busy);
  return unlessLate(() => unlessChanged(read, changed), late);
}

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
function saveMemory(dir, at) {
  runId();
  const headroom = headroomMb();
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
export function pickCommand(options) {
  const { queue, workflow, repository, dir, registry, "pick-only": pickOnly = "false", flow = "plan" } = options;
  ownersOf(queue);
  const todoLimit = queueLimit(options, "todo-limit", "refine");
  const mergeLimit = queueLimit(options, "merge-limit", "build");
  const at = new Date().toISOString();
  const memoryMb = saveMemory(dir, at);
  const deadline = performance.timeOrigin + PICK_MS;
  const tick = { queue, workflow, repository, dir, pickOnly, memoryMb };
  const rules = { todoLimit, mergeLimit, flow: flowOf(flow), deadline };
  // A connection lost during the pick ends the tick busy, and reask then skips
  // the tick too (`offline`). The next tick waits for it in its preflight.
  const take = () => {
    const chosen = choose({ ...tick, ...rules });
    provePicked(chosen, { queue, registry });
    return chosen;
  };
  const picked = unlessOffline(take, (reason) => ({ state: "busy", issue: null, reason, offline: true }));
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
