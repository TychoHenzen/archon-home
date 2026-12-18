// The Projects and the first fire that the idle-fire tests start from (#168).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { importDodGuard } from "../../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { fire } from "./idle-fire.mjs";
import { github, readsOf } from "./idle-github.mjs";
import { finished } from "./idle-rows.mjs";

export const { REFINED_BODY } = await importDodGuard("lib", "refined-body.test-support.mjs");

// The most GitHub requests a fire that found nothing to do may make (#168).
export const BUDGET = 10;
export const GATE = /3 roots with an open pull request wait for the merge queue/u;

export const open = (number, status, extra = {}) => ({ number, status, state: "open", ...extra });
const merging = (number) => open(number, "In Progress", { pull: true });

// Three roots with an open pull request wait for the merge queue, which is the build queue's merge_limit
// (idle-fire.mjs decider), so the build queue starts no Todo root. Root 50 is refined and waits for it.
export const gated = () => [
  ...finished(3),
  merging(101),
  merging(102),
  merging(103),
  open(50, "Todo", { issue: { body: REFINED_BODY } }),
  open(60, "Backlog"),
];

// The snapshot a fire left in `dir` for the build queue's sweep.
export const annotated = (dir) => JSON.parse(readFileSync(join(dir, "annotated.json"), "utf8"));

// A hub whose first fire has read the whole Project and saved it, and the store it saved it in.
export function started(t, rows, queue = "build") {
  const hub = github(rows);
  const store = scratch(t, "pbi-store-");
  const { picked } = fire(t, queue, hub, store);
  return { hub, store, picked, reads: readsOf(hub) };
}
