// The pair the pair step wrote beside a comparison (run 1 has 4 steps and
// run 2 has 6), and the problems the contrast step names when it rejects
// the comparison.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";
import { contrast } from "../debug.mjs";

const run = (k, kind, steps) => ({
  k,
  kind,
  steps,
  issue: 50 + k,
  repository: "o/r",
  workflow: "w",
  runId: `run-${k}`,
});

export function paired(t, comparison) {
  const dir = scratch(t, "contrast-");
  const runs = [run(1, "clean", 4), run(2, "rework", 6)];
  const pair = { stage: "refine-spec", runs };
  writeFileSync(join(dir, "pair.json"), JSON.stringify(pair));
  writeFileSync(join(dir, "contrast.json"), JSON.stringify(comparison));
  return dir;
}

function thrown(action) {
  try {
    action();
  } catch (error) {
    return error;
  }
  return assert.fail("the comparison was accepted");
}

// The problems the rejection names, one each. Any other error, such as a
// TypeError, fails the test.
export function problemsOf(t, comparison) {
  const dir = paired(t, comparison);
  const { message } = thrown(() => contrast({ dir }));
  assert.match(message, /^the comparison is rejected:\n- /);
  return message.split("\n- ").slice(1);
}

// The report's table rows under "What differed".
export function whatDiffered(report) {
  const section = report.split("### What differed")[1].split("### Lesson")[0];
  return section.split("\n").filter((line) => line.startsWith("| r"));
}
