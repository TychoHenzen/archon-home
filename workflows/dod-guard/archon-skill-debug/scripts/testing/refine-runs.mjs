// E1's refine-spec runs in a stand-in archon.db, and the pair step run on
// them with their sessions' transcripts on disk.
import { readFileSync } from "node:fs";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { pair } from "../debug.mjs";
import { archonDb } from "./archon-db.mjs";
import { loop, pick, stage } from "./events.mjs";
import { transcripts } from "./transcripts.mjs";

const pass = (root) => loop(["roots", root], ["steps", 1]);

// #45 stopped blocked and ran a second time, #50 ran once and advanced, and
// #44 ran once, earlier. A stage in a loop pass that names no issue is left
// out.
export const E1 = {
  runs: [
    { id: "run-c", workflow: "pbi-refine-queue" },
    { id: "run-a", workflow: "pbi-refine-queue" },
    { id: "run-b", workflow: "pbi", inputs: { issue: "45" } },
    { id: "run-d", workflow: "pbi-refine-queue" },
  ],
  events: [
    pick("run-c", "2026-12-01 08:50:00", 44),
    stage("run-c", "2026-12-01 09:00:00", {
      session: "s44",
      outcome: "advanced",
      loopPath: pass(1),
    }),
    stage("run-c", "2026-12-01 09:20:00", {
      session: "s-none",
      outcome: "advanced",
      loopPath: pass(2),
    }),
    pick("run-a", "2026-12-01 09:55:00", 45),
    stage("run-a", "2026-12-01 10:00:00", {
      session: "s45a",
      outcome: "blocked",
      loopPath: pass(1),
    }),
    stage("run-b", "2026-12-01 11:00:00", {
      session: "s45b",
      outcome: "advanced",
      step: "refine-spec",
      composed: false,
    }),
    pick("run-d", "2026-12-01 11:55:00", 50),
    stage("run-d", "2026-12-01 12:00:00", {
      session: "s50",
      outcome: "advanced",
      loopPath: pass(1),
      composed: false,
    }),
  ],
};

// Bash steps in each session's transcript, after its prompt.
export const SESSIONS = { s44: 2, s45a: 5, s45b: 2, s50: 3 };

// The pair step on E1's runs, with the database's bytes from before it ran.
export function pairE1(t, sessions = SESSIONS) {
  const db = archonDb(t, E1);
  transcripts(t, sessions);
  const before = readFileSync(db);
  const dir = scratch(t, "contrast-");
  const shown = pair({ dir, stage: "refine-spec", db });
  return { db, before, dir, shown };
}
