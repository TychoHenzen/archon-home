// pbi-upkeep-queue's collect node: reads the open alerts and the issues filed
// for them, and says what the file node would write.
import { mkdirSync } from "node:fs";
import process from "node:process";
import { runProcess } from "../../archon-pbi/scripts/discoveries.mjs";
import { busyWith, liveRuns } from "../../archon-pbi/scripts/runs.mjs";
import { linkedProject } from "../../archon-shared/scripts/backlog.mjs";
import { unlessOffline } from "../../archon-shared/scripts/network.mjs";
import { planUpkeep, readAlerts, readFiled } from "./alerts.mjs";
import { alertsPath, collectedPath, writeJson } from "./run-files.mjs";
import { plural } from "./texts.mjs";

const describe = ({ repairs, actions }) =>
  [
    ...actions.map(({ kind, key, issue, alerts, beside = [] }) => {
      const numbers = alerts.map(({ number }) => `#${number}`).join(", ");
      const name = decodeURIComponent(key.split("/")[1]);
      const past = beside.length > 0 ? ` beside ${beside.map(({ issue: open }) => `#${open}`).join(", ")}` : "";
      return kind === "file" ? `file ${name}${past} (alert ${numbers})` : `comment on #${issue} for ${name} (alert ${numbers})`;
    }),
    ...repairs.map(({ issue }) => `keep the markers of #${issue} in a comment`),
  ].join("; ");

function choose({ repository, dir, workflow, preview, max }) {
  const self = process.env.WORKFLOW_ID;
  if (!self) {
    throw new Error("WORKFLOW_ID is not set; Archon sets it for every node of a run");
  }
  const busy = busyWith(liveRuns(process.cwd()), workflow, self);
  if (busy.length > 0) {
    return { state: "busy", count: 0, reason: `${workflow} is already running (${busy.map(({ id }) => id).join(", ")})` };
  }
  const alerts = readAlerts(runProcess, repository);
  const project = linkedProject(runProcess, repository);
  const plan = planUpkeep({ alerts, filed: readFiled(runProcess, repository, project), limit: max });
  const stale = plan.stale.map(({ alert, issues }) => `alert #${alert} (closed ${issues.map((n) => `#${n}`).join(", ")})`);
  const behind = stale.length > 0 ? `; open behind closed issues, so not filed again: ${stale.join(", ")}` : "";
  const count = plan.actions.length + plan.repairs.length;
  if (count === 0) {
    const none = alerts.length === 0 ? "no Dependabot alert is open" : `all ${plural(alerts.length, "open Dependabot alert")} are tracked`;
    return { state: "idle", count: 0, reason: `${none}${behind}` };
  }
  const left = plan.waiting - plan.actions.length;
  const more = left > 0 ? `; ${plural(left, "more package")} wait for the next run` : "";
  if (preview) {
    return { state: "preview", count, reason: `would ${describe(plan)}${more}${behind}` };
  }
  writeJson(alertsPath(dir), { alerts, limit: max });
  return { state: "ready", count, reason: `${describe(plan)}${more}${behind}` };
}

// With --pick-only=true it says what it would file and changes nothing on
// GitHub. The result is also written to collected.json for report.
export function collectCommand({ repository, dir, workflow, "pick-only": pickOnly = "false", limit = "10" }) {
  const max = Number(limit);
  if (!Number.isInteger(max) || max < 1) {
    throw new Error(`--limit must be a whole number above 0, not ${limit}`);
  }
  mkdirSync(dir, { recursive: true });
  // A connection lost while it reads ends the tick busy, and the next one waits for it (network.mjs).
  const take = () => choose({ repository, dir, workflow, preview: pickOnly === "true", max });
  const chosen = unlessOffline(take, (reason) => ({ state: "busy", count: 0, reason }));
  writeJson(collectedPath(dir), chosen);
  return JSON.stringify(chosen);
}
