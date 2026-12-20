// The shape of every queue's tick and its worker run (archon-shared/scripts/worker.mjs):
// a tick builds no worktree, and a worker starts at one node only, once the
// tick's pick or collect has found work. These read the workflow files, since
// the dry-run fixtures prove how the nodes behave and not which settings the
// run carries into Archon.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  IN_PLACE,
  refusedIsolation,
  WORKERS,
} from "../../archon-shared/scripts/worker.mjs";
import { STAGES } from "./dispatch-stages.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");

// A tick, the folder its file is in, and the node whose `when` guards its worker.
const TICKS = [
  { name: "pbi-refine-queue", folder: "archon-pbi-refine-queue", finds: "pick", state: "picked" },
  { name: "pbi-build-queue", folder: "archon-pbi-build-queue", finds: "pick", state: "picked" },
  { name: "pbi-merge-queue", folder: "archon-pbi-merge-queue", finds: "pick", state: "picked" },
  { name: "pbi-discovery-queue", folder: "archon-pbi-discovery-queue", finds: "collect", state: "ready" },
  { name: "pbi-follow-up-queue", folder: "archon-pbi-follow-up-queue", finds: "collect", state: "ready" },
];
// The upkeep queue has no worker: it only reads and writes GitHub. Nor has the
// dispatch run, which only reads GitHub and fires the stages' bindings.
const NO_WORKER = [
  { name: "pbi-upkeep-queue", folder: "archon-pbi-upkeep-queue" },
  { name: "pbi-dispatch", folder: "archon-pbi-dispatch" },
];

const textOf = ({ name, folder }) => read(`${folder}/${name}.yaml`);

// The lines of node `id`, up to the next node of the workflow.
function nodeOf(text, id) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line === `  - id: ${id}`);
  assert.notEqual(start, -1, `no node ${id}`);
  const next = lines.findIndex((line, at) => at > start && /^ {2}- id: /u.test(line));
  return lines.slice(start, next === -1 ? undefined : next).join("\n");
}

const idsOf = (text) => [...text.matchAll(/^ {2}- id: (\S+)$/gmu)].map(([, id]) => id);

// E1: with no worktree on the tick, an idle fire has nothing for Archon to build.
// That holds only for a binding that asks isolation "default": Archon 0.19.0
// refuses to start a binding that asks "worktree" for a workflow whose
// `worktree: enabled` is false (README "Timer bindings"; worker.mjs
// refusedIsolation), so the README's example binding is held to it below.
for (const tick of [...TICKS, ...NO_WORKER]) {
  test(`${tick.name} builds no worktree, and does not count as one that changes the checkout`, () => {
    const text = textOf(tick);
    assert.match(text, /^worktree:\n {2}enabled: false$/mu);
    assert.match(text, /^mutates_checkout: false$/mu);
    assert.doesNotMatch(text, /initSubmodules/u);
  });
}

// The dispatch run fires every stage from the checkout it is live in itself, so
// Archon skips a stage that may change files there, at every fire.
for (const { workflow } of STAGES) {
  test(`${workflow} can start while the dispatch run that fires it is live`, () => {
    const text = textOf({ name: workflow, folder: `archon-${workflow}` });
    assert.match(text, /^worktree:\n {2}enabled: false$/mu);
    assert.match(text, /^mutates_checkout: false$/mu);
  });
}

// A tick only picks, checks and reports. A node that asked a session, started a
// child workflow or ran a loop would need the checkout the tick does not own.
for (const tick of [...TICKS, ...NO_WORKER]) {
  test(`${tick.name} has script nodes only, and none runs a session`, () => {
    const text = textOf(tick);
    const nodes = idsOf(text);
    assert.ok(nodes.length >= 3, nodes.join(", "));
    for (const id of nodes) {
      const node = nodeOf(text, id);
      assert.match(node, /\n {4}bash: \|\n/u, `${id} is not a bash node`);
      assert.doesNotMatch(node, /\n {4}(?:prompt|command|workflow|loop|include|ask|approval):/u, id);
    }
  });
}

// E1, E2 and E3: the worker is started at one node, behind the `when` that
// holds only for a tick that found work, so an idle tick never starts it.
for (const tick of TICKS) {
  test(`${tick.name} starts its worker at one node, and only once it found work`, () => {
    const text = textOf(tick);
    const starts = [...text.matchAll(/\.mjs" work --/gu)];
    assert.equal(starts.length, 1, "the worker starts in exactly one place");
    const work = nodeOf(text, "work");
    assert.ok(work.includes('.mjs" work --'));
    assert.ok(work.includes(`when: "$${tick.finds}.output.state == '${tick.state}'"`), work);
    assert.ok(work.includes(`--workflow=${tick.name}`));
    // The cleanup of a half-built worktree is inside the node, so its timeout
    // covers the wait for Archon and the cleanup.
    assert.match(work, /\n {4}timeout: \d+\n/u);
  });

  test(`${tick.name} checks no worktree in its preflight, since the worker proves its own`, () => {
    assert.match(nodeOf(textOf(tick), "preflight"), /preflight .*--in-place=true/u);
  });

  // E2 and E3: a worktree Archon could not build is the worker node's "gave-up"
  // outcome, which is a success of the node, and the node that closes the tick
  // waits for it and still runs, so the run ends completed and says why.
  test(`${tick.name}'s work node declares run a required string, which a refused start prints as ""`, () => {
    const work = nodeOf(textOf(tick), "work");
    assert.match(work, /run: \{ type: string \}/u);
    assert.match(work, /required: \[[^\]]*\brun\b[^\]]*\]/u);
  });

  test(`${tick.name} lets the worker's give-up end the run completed`, () => {
    const text = textOf(tick);
    assert.ok(nodeOf(text, "work").includes("enum: [started, gave-up]"));
    const last = nodeOf(text, tick.finds === "pick" ? "close" : "report");
    assert.match(last, /depends_on: \[[^\]]*\bwork\b[^\]]*\]/u);
    if (tick.finds === "pick") {
      assert.match(last, /trigger_rule: one_success/u);
    }
  });
}

// Keeps: each worker is a queue run from its pick on, in a worktree Archon builds
// with the repository's submodules, so CardCleaner's and write-off's runs still
// get their Assets submodule. A workflow that set `worktree.enabled: false` or
// `initSubmodules: false` would take that away.
for (const [queue, worker] of Object.entries(WORKERS)) {
  test(`${worker} runs in the worktree Archon builds, with the submodules`, () => {
    const text = read(`archon-${worker}/${worker}.yaml`);
    assert.doesNotMatch(text, /^worktree:/mu);
    assert.doesNotMatch(text, /^mutates_checkout:/mu);
    assert.doesNotMatch(text, /initSubmodules/u);
    assert.match(text, new RegExp(`^name: ${worker}$`, "mu"));
    assert.ok(text.includes(`${queue}`), `${worker} names the ${queue} tick`);
  });

  test(`${worker} begins by adopting the tick's folder, and its first node is the only one without a dependency`, () => {
    const text = read(`archon-${worker}/${worker}.yaml`);
    const [first, ...rest] = idsOf(text);
    assert.ok(nodeOf(text, first).includes(" adopt --source="), first);
    for (const id of rest) {
      assert.match(nodeOf(text, id), /\n {4}depends_on: \[/u, `${id} depends on an earlier node`);
    }
  });
}

test("the plugin lists every tick and every worker, so Archon finds a worker by the name its tick starts", () => {
  const { entrypoints } = JSON.parse(read("archon-plugin.json"));
  for (const worker of Object.values(WORKERS)) {
    assert.equal(entrypoints[worker], `archon-${worker}/${worker}.yaml`);
  }
  for (const { name, folder } of [...TICKS, ...NO_WORKER]) {
    assert.equal(entrypoints[name], `${folder}/${name}.yaml`);
  }
});

// E1, the binding's side: Archon 0.19.0 refuses to start a binding whose
// isolation is "worktree" for a workflow that sets `worktree: enabled: false`,
// so the tick's own setting does not outrank the binding's. The README's
// example binding of a queue tick therefore asks isolation "default"
// (GH-4909726997).
test("the README's example tick binding asks isolation default", () => {
  const readme = read("README.md");
  const json = /```json\n([\s\S]*?)\n```/gu;
  const blocks = [...readme.matchAll(json)].map(([, text]) => text);
  const ticks = blocks.filter((text) => text.includes('"pbi-build-queue"'));
  assert.equal(ticks.length, 1);
  assert.equal(JSON.parse(ticks[0]).binding.launch.isolation.kind, "default");
  assert.match(readme, /must ask `isolation: default`, not `worktree`/u);
  assert.match(readme, /requires\nin-place execution/u);
});

test("IN_PLACE names exactly the workflows that run in place", () => {
  const ticks = [...TICKS, ...NO_WORKER].map(({ name }) => name).sort();
  assert.deepEqual([...IN_PLACE].sort(), ticks);
});

test("refusedIsolation refuses worktree for a queue that runs in place", () => {
  const refusal = refusedIsolation("pbi-refine-queue", "worktree");
  assert.match(refusal, /requires in-place execution/u);
  assert.equal(refusedIsolation("pbi-refine-queue", "default"), "");
  assert.equal(refusedIsolation("pbi-metrics", "worktree"), "");
  assert.equal(refusedIsolation("pbi-build-work", "worktree"), "");
});
