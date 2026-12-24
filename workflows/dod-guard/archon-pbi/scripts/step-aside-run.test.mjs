// #267, E1: what the rest of the run does after its checkout stepped aside. The
// next route stops, close leaves the issue as it is with no hold or park,
// settle records no step, and the stage nodes wait for the checkout.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { settleRoot } from "./pbi-close.mjs";
import { routeCommand } from "./pbi-route.mjs";
import { HOLDER, collision, liveRun } from "./testing/step-aside.mjs";
import { pbiIn, pick } from "./testing/pbi-run.mjs";

const stepAside = (t) => collision(t, (path) => [liveRun(path)]);

test("E1: the run's next route stops, and close leaves the issue as it is with no hold or park", (t) => {
  const { dir, step } = stepAside(t);
  step();
  const routed = JSON.parse(routeCommand({ queue: "merge", repository: "o/r", dir, issue: "3", history: "" }));
  assert.equal(routed.action, "stop");
  assert.ok(routed.reason.includes(HOLDER), routed.reason);
  assert.equal(JSON.parse(readFileSync(join(dir, "route.json"), "utf8")).action, "stop");
  const fail = () => assert.fail("a run that stepped aside reads and posts nothing");
  const root = { queue: "merge", repository: "o/r", dir, number: 3, past: [], max: 10 };
  const closed = settleRoot(root, { queueOf: fail, parks: fail, failedOf: () => null });
  assert.equal(closed.code, 0);
  assert.equal(closed.fields.parked, false);
  assert.ok(closed.fields.reason.includes(HOLDER), closed.fields.reason);
});

test("E1: settle records no step for a run that stepped aside, so no stop is counted", (t) => {
  const { repo, dir, step } = stepAside(t);
  step();
  const stepFile = join(dir, "step.json");
  writeFileSync(stepFile, JSON.stringify({ pick: pick("complete-pr"), merge: null, complete: null }));
  const history = join(dir, "history.json");
  const options = ["--queue=merge", `--step=${stepFile}`, `--history=${history}`, "--repository=o/r"];
  const args = ["settle", ...options, `--repo=${repo}`];
  const { LOG_DIR: _logs, WORKFLOW_ID: _run, ...env } = process.env;
  const result = pbiIn(args, repo, env);
  assert.equal(result.status, 0, result.stderr);
  const settled = JSON.parse(result.stdout);
  assert.deepEqual([settled.decision, settled.parked], ["none", false]);
  assert.equal(existsSync(history), false);
});

test("pbi-step's stage nodes wait for a checkout that did not step aside", () => {
  const url = new URL("../../archon-pbi-step/pbi-step.yaml", import.meta.url);
  const text = readFileSync(fileURLToPath(url), "utf8").replaceAll("\r\n", "\n");
  const nodes = text.split("\n  - id: ").slice(1);
  const after = nodes.filter((node) => node.includes("depends_on: [checkout]"));
  assert.ok(after.length >= 6, `${after.length} nodes follow the checkout`);
  for (const node of after) {
    assert.match(node, /\n {4}when: "[^\n]*&& \$checkout\.output\.aside == ''"\n/u, node.split("\n")[0]);
  }
  const checkout = nodes.find((node) => node.startsWith("checkout\n"));
  assert.match(checkout, /output_format:\n {6}type: object\n {6}properties:\n {8}aside: \{ type: string \}/u);
});
