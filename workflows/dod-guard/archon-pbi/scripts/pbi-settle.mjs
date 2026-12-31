// Apply the bounded resolver's checked decision to the stopped root.
export { settleCommand } from "./settle-step.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { askOwner } from "./ask.mjs";
import { issueOpen } from "./answers.mjs";
import { runProcess } from "./discoveries.mjs";
import { holdWithFollowUp } from "./follow-up.mjs";
import { holdIssue } from "./hold.mjs";
import { moveIssue, takesIssues } from "./move.mjs";
import { readJson, writeJson } from "./pbi-io.mjs";
import { reroutesOf } from "./pbi-route.mjs";
import { REROUTE_FILE, RESOLVED_FILE, resolution, resolvedOf } from "./resolve.mjs";
import { oneLine } from "./route.mjs";
import { SETTLED_FILE } from "./settle-work.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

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
