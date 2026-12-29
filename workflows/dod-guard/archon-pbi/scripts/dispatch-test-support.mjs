import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { planCommand } from "./dispatch.mjs";

export const PACK = fileURLToPath(new URL("../..", import.meta.url));
export const REPO = "o/r";
export const NOW = Date.parse("2026-12-15T12:00:00Z");
export const admitted = JSON.stringify({
  outcome: "matched",
  bindings: [
    { status: "complete", error: null, forgeRefusal: null, requestStatus: "admitted", disposition: { runId: "run-9" } },
  ],
});

export function bind(triggers, id, workflow, { interval = 900, inputs = {} } = {}) {
  const launch = { cwd: process.cwd(), workflowName: workflow, inputs, isolation: { kind: "default" } };
  writeFileSync(
    join(triggers, `${id}.json`),
    JSON.stringify({ version: 1, binding: { bindingId: id, launch }, schedule: { intervalSeconds: interval } }),
  );
}

export function layout(t) {
  const root = scratch(t);
  const made = { triggers: join(root, "triggers"), state: join(root, "state"), dir: join(root, "run") };
  mkdirSync(made.triggers, { recursive: true });
  mkdirSync(made.dir, { recursive: true });
  bind(made.triggers, "o-merge", "pbi-merge-queue", { inputs: { flow: "spec" } });
  bind(made.triggers, "o-metrics", "pbi-metrics", { interval: 86400 });
  return made;
}

export function planned(t, { fireWhat = ["merge"] } = {}) {
  const made = layout(t);
  const preview = () => ({ state: fireWhat.includes("merge") ? "preview" : "idle", issue: 8, reason: "x" });
  const seams = { triggers: made.triggers, state: made.state, now: NOW, pack: PACK, preview };
  planCommand({ dir: made.dir, repository: REPO }, seams);
  return made;
}
