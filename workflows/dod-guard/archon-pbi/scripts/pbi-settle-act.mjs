import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askOwner } from "./ask.mjs";
import { issueOpen } from "./answers.mjs";
import { run } from "./checkout.mjs";
import { runProcess } from "./discoveries.mjs";
import { holdWithFollowUp } from "./follow-up.mjs";
import { holdIssue } from "./hold.mjs";
import { takesIssues } from "./move.mjs";
import { moveRoot } from "./pbi-settle-move.mjs";
import { readJson, writeJson } from "./pbi-io.mjs";
import { reroutesOf } from "./pbi-route.mjs";
import { REROUTE_FILE, RESOLVED_FILE, resolution, resolvedOf } from "./resolve.mjs";

const SETTLED_FILE = "settled.json";

const emptyAction = () => ({
  rerouted: false,
  owner: "",
  parked: false,
  asked: false,
  waits_on: "",
  moved_to: "",
  problem: "",
});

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
  return applyChoice({ chosen, decided, dir, repo, parks, reroutes });
}

function applyChoice({ chosen, decided, dir, repo, parks, reroutes }) {
  const acted = emptyAction();
  if (chosen.reroute) return recordReroute({ reroute: chosen.reroute, dir, reroutes, acted });
  if (chosen.wait) return recordWait({ wait: chosen.wait, decided, parks, acted });
  return finishChoice({ chosen, decided, dir, repo, parks, acted });
}

function recordReroute({ reroute, dir, reroutes, acted }) {
  writeJson(join(dir, REROUTE_FILE), [...reroutes, reroute]);
  return { out: JSON.stringify({ ...acted, rerouted: true, owner: reroute.owner }), code: 0 };
}

function recordWait({ wait, decided, parks, acted }) {
  const held = holdWithFollowUp({ ...decided, ...wait }, parks);
  const out = { ...acted, parked: held.ok, waits_on: wait.on, problem: held.problem ?? "" };
  return { out: JSON.stringify(out), code: held.ok ? 0 : 1 };
}

function finishChoice({ chosen, decided, dir, repo, parks, acted }) {
  const moved = chosen.move
    ? moveRoot({ repository: decided.repository, issue: decided.issue, ...chosen.move, dir })
    : null;
  if (moved?.moved) {
    const out = { ...acted, moved_to: moved.moved, problem: moved.problem };
    return { out: JSON.stringify(out), code: 0 };
  }
  const reason = moved ? moved.failed : chosen.hold?.reason;
  if (reason) return recordHold({ chosen, decided, moved, reason, parks, acted });
  return askForDecision({ chosen, decided, repo, parks, acted });
}

function recordHold({ chosen, decided, moved, reason, parks, acted }) {
  const held = holdIssue({
    repository: decided.repository,
    issue: decided.issue,
    reason,
    reviewPlan: decided.queue === "merge" && !moved ? decided.decision.reviewTarget : null,
  }, parks);
  const problem = [chosen.problem, moved?.problem ?? "", held.problem ?? ""].filter(Boolean).join("; ");
  return { out: JSON.stringify({ ...acted, parked: held.ok, problem }), code: held.ok ? 0 : 1 };
}

function askForDecision({ chosen, decided, repo, parks, acted }) {
  const asked = askOwner({
    repository: decided.repository,
    issue: decided.issue,
    question: chosen.ask,
    cwd: repo,
  }, parks);
  const problem = [chosen.problem, asked.problem].filter(Boolean).join("; ");
  const out = { ...acted, parked: asked.parked, asked: asked.asked, problem };
  return { out: JSON.stringify(out), code: asked.parked ? 0 : 1 };
}
