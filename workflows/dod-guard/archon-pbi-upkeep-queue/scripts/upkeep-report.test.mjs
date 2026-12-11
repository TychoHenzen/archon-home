// upkeep's report says why a run stopped, from the files its nodes wrote.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRun } from "../../archon-shared/scripts/dod-guard-copy.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";

const UPKEEP = fileURLToPath(new URL("./upkeep.mjs", import.meta.url));

// The report node of the run whose folder is `run`, as Archon starts it.
function report(run) {
  const result = spawnSync(
    process.execPath,
    [UPKEEP, "report", `--dir=${join(run, "upkeep")}`],
    { env: { ...process.env, ARTIFACTS_DIR: run }, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("E2: a run whose dod-guard pin failed reports the pin's problem", (t) => {
  const run = scratch(t, "upkeep-run-");
  const home = scratch(t, "queue-dod-guard-");
  assert.throws(
    () => pinRun({ dir: run, home, url: join(home, "no-such-repo") }),
    /could not be read/u,
  );
  const { state, reason } = report(run);
  assert.equal(state, "failed");
  assert.match(reason, /^dod-guard's master on GitHub could not be read/u);
  assert.match(reason, /The queue copy at .+ is unchanged\. git said: ./u);
  // Once upkeep's own check ran, its problem is the one the report gives.
  mkdirSync(join(run, "upkeep"));
  writeFileSync(
    join(run, "upkeep", "preflight.json"),
    JSON.stringify({ repository: "", problem: "no Project is linked" }),
  );
  assert.equal(report(run).reason, "no Project is linked");
});
