// upkeep's report says why a run stopped, from the files its nodes wrote, and
// does so without loading dod-guard from the owner's checkout: a run whose pin
// failed has no pin file, and its report still runs (#143).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runNode } from "../../archon-pbi/scripts/testing/nodes.mjs";
import { PIN_FILE, pinRun } from "../../archon-shared/scripts/dod-guard-copy.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { OWNER_CHECKOUT, watchLoads } from "../../archon-shared/scripts/testing/watch-loads.mjs";

const QUEUE = "archon-pbi-upkeep-queue/pbi-upkeep-queue.yaml";

// The report node of the run whose folder is `run`, as Archon starts it. It
// fails the test when the node loads any module from the owner's dod-guard
// checkout.
function report(t, run) {
  const watch = watchLoads(t, OWNER_CHECKOUT);
  const ran = runNode({ file: QUEUE, id: "report", substitutions: {}, dir: run, env: watch.env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(watch.loaded(), [], "the report loaded dod-guard from the owner's checkout");
  return JSON.parse(ran.stdout);
}

test("E1: a run with no pin file reports without loading dod-guard from the owner's checkout", (t) => {
  const run = scratch(t, "upkeep-run-");
  assert.equal(existsSync(join(run, PIN_FILE)), false);
  const reported = report(t, run);
  assert.equal(reported.state, "failed");
  assert.equal(reported.reason, "collect did not finish; the run's log says why");
});

test("E2: a run whose dod-guard pin failed reports the pin's problem", (t) => {
  const run = scratch(t, "upkeep-run-");
  const home = scratch(t, "queue-dod-guard-");
  assert.throws(
    () => pinRun({ dir: run, home, url: join(home, "no-such-repo") }),
    /could not be read/u,
  );
  assert.equal(existsSync(join(run, PIN_FILE)), false);
  const { state, reason } = report(t, run);
  assert.equal(state, "failed");
  assert.match(reason, /^dod-guard's master on GitHub could not be read/u);
  assert.match(reason, /The queue copy at .+ is unchanged\. git said: ./u);
  // Once upkeep's own check ran, its problem is the one the report gives.
  mkdirSync(join(run, "upkeep"));
  writeFileSync(
    join(run, "upkeep", "preflight.json"),
    JSON.stringify({ repository: "", problem: "no Project is linked" }),
  );
  assert.equal(report(t, run).reason, "no Project is linked");
});
