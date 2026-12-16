// Runs a queue's report node for a run whose dod-guard pin failed, which is a
// run with no pin file, and shows the node read nothing from the owner's
// dod-guard checkout (#143).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PIN_FILE } from "../../../archon-shared/scripts/dod-guard-copy.mjs";
import { OWNER_CHECKOUT, watchLoads } from "../../../archon-shared/scripts/testing/watch-loads.mjs";
import { runNode } from "./nodes.mjs";

// Runs node `report` of the workflow `file` on the run folder `dir`, and
// returns what it printed. It fails the test when the node exits with an
// error, when `dir` holds a pin file, or when the node loads any module from
// the owner's checkout.
export function reportWithNoPin(t, file, dir) {
  assert.equal(existsSync(join(dir, PIN_FILE)), false, "the run has no pin file");
  const watch = watchLoads(t, OWNER_CHECKOUT);
  const ran = runNode({ file, id: "report", substitutions: {}, dir, env: watch.env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(watch.loaded(), [], `${file}: its report loaded dod-guard from the owner's checkout`);
  return JSON.parse(ran.stdout);
}
