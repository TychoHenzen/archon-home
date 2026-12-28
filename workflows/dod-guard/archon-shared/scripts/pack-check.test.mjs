import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkFixtures, checkValidator, describe, HOME_MARKER, judge, kindOf, ownWorkflows, prepareHome, readOwned,
  readReport,
} from "./pack-check.mjs";
import { scratch } from "./testing.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const bare = {
  level: "warning",
  code: "shell_output_ref",
  nodeId: "pick",
  field: "bash",
  message: "A bare $nodeId.output / $LOOP_PREV.nodeId.output substitution can word-split and expand globs when a large output spills to a file",
  hint: 'Assign, then quote the variable: `var=$node.output.field; printf "%s" "$var"`',
};
const quoted = {
  ...bare,
  message: "`\"$nodeId.output\"` - wrapping a substitution that is already shell-quoted by Archon produces the wrong value",
};
const stops = { level: "warning", field: "stops", message: "outcome 'failed' starts no step on the item", hint: "List it in returns.ends" };
const report = (...results) => ({ results: results.map(([workflowName, ...issues]) => ({ workflowName, valid: true, issues })) });
const owns = (workflow, node, kind, issue = 123) => ({ issue, workflow, node, kind });

test("a warning is named by its shape, not its wording", () => {
  assert.equal(kindOf(bare), "bare");
  assert.equal(kindOf(quoted), "quoted");
  assert.equal(kindOf(stops), "stops");
});

test("a warning another issue owns passes, and any other warning fails", () => {
  const owned = [owns("pbi-step", "fit", "bare")];
  const mine = judge(report(["pbi-step", { ...bare, nodeId: "fit" }]), owned);
  assert.deepEqual([mine.unowned.length, mine.owned.length, mine.errors.length], [0, 1, 0]);
  assert.equal(describe(mine).ok, true);

  const stray = judge(report(["pbi-step", { ...bare, nodeId: "fit" }, { ...bare, nodeId: "plans" }]), owned);
  assert.deepEqual(stray.unowned.map((item) => [item.workflow, item.node, item.kind]), [["pbi-step", "plans", "bare"]]);
  const verdict = describe(stray);
  assert.equal(verdict.ok, false);
  assert.match(verdict.text, /1 warning\(s\) that no issue owns/u);
  assert.match(verdict.text, /pbi-step \/ plans \(bare\)/u);
});

test("an owned entry does not cover another workflow, another node or another kind of warning", () => {
  const owned = [owns("pbi-step", "fit", "bare")];
  for (const [workflow, issue] of [
    ["pbi-build-queue", { ...bare, nodeId: "fit" }],
    ["pbi-step", { ...bare, nodeId: "fit-2" }],
    ["pbi-step", { ...quoted, nodeId: "fit" }],
  ]) {
    assert.equal(judge(report([workflow, issue]), owned).unowned.length, 1, `${workflow} ${issue.nodeId} ${kindOf(issue)}`);
  }
});

test("a new warning in a node whose old one is owned is not covered", () => {
  const twice = report(["pbi-step", { ...bare, nodeId: "fit" }, { ...bare, nodeId: "fit" }]);
  const verdict = judge(twice, [owns("pbi-step", "fit", "bare")]);
  assert.deepEqual([verdict.owned.length, verdict.unowned.length], [1, 1]);
});

test("an error fails even in a node whose warning is owned, and an invalid workflow with no message fails", () => {
  const owned = [owns("pbi-step", "fit", "bare")];
  const error = { level: "error", nodeId: "fit", field: "bash", message: "unknown node reference" };
  const broken = judge(report(["pbi-step", { ...bare, nodeId: "fit" }, error]), owned);
  assert.equal(broken.errors.length, 1);
  assert.equal(describe(broken).ok, false);
  const silent = judge({ results: [{ workflowName: "x", valid: false, issues: [] }] }, []);
  assert.equal(describe(silent).ok, false);
});

test("an owned entry whose warning is gone is named so it can be deleted, without failing", () => {
  const verdict = judge(report(["pbi-step"]), [owns("pbi-step", "fit", "bare", 123)]);
  assert.equal(describe(verdict).ok, true);
  assert.match(describe(verdict).text, /gone\. Delete these entries:\n {2}pbi-step \/ fit \(bare\), issue #123/u);
});

test("readReport reads the validator's JSON and refuses anything else", () => {
  assert.equal(readReport(`{"source":"x","results":[]}`).results.length, 0);
  assert.throws(() => readReport("Error: not a report"), /JSON|results/u);
  assert.throws(() => readReport("{}"), /no results/u);
});

// The list is empty while no open issue owns a warning.
test("the owned list in the pack is well formed", () => {
  const owned = readOwned();
  for (const { issue, kind } of owned) {
    assert.ok(Number.isInteger(issue) && issue > 0, `issue ${issue}`);
    assert.ok(["bare", "quoted"].includes(kind), `kind ${kind}`);
  }
  const keys = owned.map((e) => `${e.workflow}/${e.node}/${e.kind}`);
  assert.equal(new Set(keys).size, keys.length, "an entry is listed twice");
});

test("readOwned refuses an entry that names no node", (t) => {
  const file = join(scratch(t, "pack-check-owned-"), "owned.json");
  writeFileSync(file, JSON.stringify({ owned: [{ issue: 1, workflow: "w", kind: "bare" }] }));
  assert.throws(() => readOwned(file), /without "node"/u);
});

// A pack of two workflows, the way a checkout holds them, and a stand-in for
// archon that records what it was asked and what its home held at the time.
function checkout(t) {
  const root = scratch(t, "pack-check-pack-");
  const pack = join(root, "dod-guard");
  mkdirSync(join(pack, "archon-one", "fixtures"), { recursive: true });
  writeFileSync(join(pack, "archon-one", "one.yaml"), "name: one\n");
  writeFileSync(join(pack, "archon-one", "fixtures", "zz-trace.stubs.yaml"), "expect: completed\n");
  mkdirSync(join(pack, ".git"));
  writeFileSync(join(pack, ".git", "config"), "x");
  return { root, pack };
}

function fakeArchon({ validate = `{"results":[]}`, status = 0 } = {}) {
  const calls = [];
  const run = (args, { env }) => {
    const home = env.ARCHON_HOME;
    const call = { args, home, workflows: existsSync(join(home, "workflows")) ? readdirSync(join(home, "workflows")) : [] };
    if (args[0] === "workflow") {
      call.fixtures = readdirSync(join(home, "workflows", "dod-guard", "archon-one", "fixtures"));
    }
    calls.push(call);
    if (args[0] === "provider") {
      mkdirSync(join(home, "plugins"), { recursive: true });
      writeFileSync(join(home, "plugins", "archon-provider-claude.exe"), "x");
      return { status: 0, stdout: "Installed", stderr: "" };
    }
    return { status, stdout: args[0] === "validate" ? validate : "3 passed, 0 failed", stderr: "" };
  };
  return { run, calls };
}

test("fixtures run in a home that holds this checkout's pack and nothing else", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon();
  // A fixture that exists only in an older copy, in a home an earlier run
  // made, must not reach the run.
  const home = join(root, "home");
  prepareHome({ pack, home, run: archon.run, env: {} });
  writeFileSync(join(home, "workflows", "dod-guard", "archon-one", "fixtures", "installed-only.stubs.yaml"), "x");
  const result = checkFixtures({ pack, home, run: archon.run, env: {} });
  assert.deepEqual(result, { out: "3 passed, 0 failed", code: 0 });
  const test = archon.calls.find((call) => call.args[0] === "workflow");
  assert.deepEqual(test.args, ["workflow", "test"]);
  assert.deepEqual(test.workflows, ["dod-guard"]);
  assert.deepEqual(test.fixtures, ["zz-trace.stubs.yaml"]);
  assert.equal(existsSync(join(home, "workflows", "dod-guard", ".git")), false);
});

test("fixtures of one workflow, and a failing fixture run, come back as the check's own result", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon({ status: 1 });
  const result = checkFixtures({ pack, home: join(root, "home"), only: "one", run: archon.run, env: {} });
  assert.equal(result.code, 1);
  assert.deepEqual(archon.calls.at(-1).args, ["workflow", "test", "one"]);
});

test("the provider is added once into a home that has none, and a home that has it is reused", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon();
  const home = join(root, "home");
  prepareHome({ pack, home, run: archon.run, env: {} });
  prepareHome({ pack, home, run: archon.run, env: {} });
  const added = archon.calls.filter((call) => call.args[0] === "provider");
  assert.equal(added.length, 1);
  assert.deepEqual(added[0].args, ["provider", "add", "claude"]);
  assert.equal(added[0].home, home);
});

test("a home whose workflows the script did not make is refused and left as it was", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon();
  const ownedFile = join(root, "owned.json");
  writeFileSync(ownedFile, JSON.stringify({ owned: [] }));
  const home = join(root, "archon-home");
  mkdirSync(join(home, "workflows", "other-pack"), { recursive: true });
  writeFileSync(join(home, "workflows", "other-pack", "keep.yaml"), "name: keep\n");
  const options = { pack, home, ownedFile, run: archon.run, env: {} };
  assert.throws(() => prepareHome(options), /other-pack/u);
  assert.throws(() => checkFixtures(options), /did not make/u);
  assert.throws(() => checkValidator(options), /did not make/u);
  assert.equal(readFileSync(join(home, "workflows", "other-pack", "keep.yaml"), "utf8"), "name: keep\n");
  assert.equal(existsSync(join(home, HOME_MARKER)), false);
  assert.equal(archon.calls.length, 0);
});

test("a home with no workflows yet, or an empty workflows folder, is taken and marked", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon();
  const fresh = join(root, "fresh");
  prepareHome({ pack, home: fresh, run: archon.run, env: {} });
  assert.equal(existsSync(join(fresh, HOME_MARKER)), true);
  const empty = join(root, "empty");
  mkdirSync(join(empty, "workflows"), { recursive: true });
  prepareHome({ pack, home: empty, run: archon.run, env: {} });
  assert.equal(existsSync(join(empty, "workflows", "dod-guard", "archon-one", "one.yaml")), true);
  assert.equal(existsSync(join(empty, HOME_MARKER)), true);
});

test("a provider that cannot be added is tried three times, then stops the check with archon's own words", (t) => {
  const { pack, root } = checkout(t);
  const tries = [];
  const run = (args) => {
    tries.push(args);
    return { status: 1, stdout: "", stderr: "no network" };
  };
  const waits = [];
  const options = { pack, home: join(root, "home"), run, env: {}, pause: (ms) => waits.push(ms) };
  assert.throws(() => prepareHome(options), /provider add claude failed after 3 tries: no network/u);
  assert.equal(tries.length, 3);
  assert.deepEqual(waits, [5000, 10000]);
});

test("a provider that fails once and then installs lets the check go on", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon();
  let failures = 1;
  const run = (args, options) => {
    if (args[0] === "provider" && failures-- > 0) {
      return { status: 1, stdout: "", stderr: "rate limited" };
    }
    return archon.run(args, options);
  };
  const result = checkFixtures({ pack, home: join(root, "home"), run, env: {}, pause: () => {} });
  assert.equal(result.code, 0);
});

test("a home made for one run is removed afterwards, and a home the caller gave is kept", (t) => {
  const { pack, root } = checkout(t);
  const archon = fakeArchon();
  checkFixtures({ pack, run: archon.run, env: {} });
  assert.equal(existsSync(archon.calls[0].home), false);
  const home = join(root, "kept");
  checkFixtures({ pack, home, run: archon.run, env: {} });
  assert.equal(existsSync(join(home, "workflows", "dod-guard")), true);
});

test("the validator runs on the home's copy of this checkout's pack and is judged against the owned list", (t) => {
  const { pack, root } = checkout(t);
  const ownedFile = join(root, "owned.json");
  writeFileSync(ownedFile, JSON.stringify({ owned: [owns("one", "pick", "bare")] }));
  const bundled = ["archon-build", { ...bare, nodeId: "theirs" }];
  const clean = fakeArchon({ validate: JSON.stringify(report(["one", bare], bundled)) });
  const ok = checkValidator({ pack, home: join(root, "home"), ownedFile, run: clean.run, env: {} });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /^ok: 1 workflows/u, "a bundled workflow's warning is not this pack's");
  const call = clean.calls.find((entry) => entry.args[0] === "validate");
  assert.deepEqual(call.args, ["validate", "workflows", "--json"], "no --workflow-source: the home's pack is checked");
  assert.deepEqual(call.workflows, ["dod-guard"]);
  assert.deepEqual(ownWorkflows(pack), ["one"]);

  const silent = fakeArchon({ validate: JSON.stringify(report(bundled)) });
  const unloaded = checkValidator({ pack, home: join(root, "home"), ownedFile, run: silent.run, env: {} });
  assert.equal(unloaded.code, 1);
  assert.match(unloaded.out, /the validator reported nothing on one/u);

  const dirty = fakeArchon({ validate: JSON.stringify(report(["one", bare, { ...bare, nodeId: "plans" }])) });
  const failed = checkValidator({ pack, home: join(root, "home"), ownedFile, run: dirty.run, env: {} });
  assert.equal(failed.code, 1);
  assert.match(failed.out, /one \/ plans \(bare\)/u);
});

test("a validator reply that is not a report fails the check and says why", (t) => {
  const { pack, root } = checkout(t);
  const ownedFile = join(root, "owned.json");
  writeFileSync(ownedFile, JSON.stringify({ owned: [] }));
  const archon = fakeArchon({ validate: "Error: provider claude is not installed" });
  const result = checkValidator({ pack, home: join(root, "home"), ownedFile, run: archon.run, env: {} });
  assert.equal(result.code, 1);
  assert.match(result.out, /could not be read/u);
});

// CI is where these checks matter: a pull request that breaks a fixture, an
// include's inputs or a node reference has to fail the required `test` job,
// and the job has to stay on a runner GitHub provides. ciProblems reads the
// job's text by its indentation, so a commented-out line is not a step, and
// it names whatever would keep the job green without running the checks.
const readCi = () => readFileSync(join(HERE, "..", "..", "..", "..", ".github", "workflows", "ci.yml"), "utf8").replaceAll("\r\n", "\n");
const packCheckRun = (command) => new RegExp(`^ {8}run: node archon-shared/scripts/pack-check\\.mjs ${command}(?: |$)`, "mu");
const SKIPS = /^ {8}(?:if|continue-on-error):/mu;

function ciProblems(ci) {
  const job = ci.slice(ci.indexOf("\n  test:\n"));
  const [header, ...steps] = job.split("\n      - ").map((part, index) => (index === 0 ? part : `        ${part}`));
  const problems = [];
  if (!/\n {4}name: test\n/u.test(header)) {
    problems.push("the job is not named test");
  }
  if (!/\n {4}runs-on: windows-latest\n/u.test(header) || /self-hosted/u.test(header)) {
    problems.push("the job does not run on windows-latest");
  }
  if (/^ {4}(?:if|continue-on-error):/mu.test(header)) {
    problems.push("the job can be skipped or allowed to fail");
  }
  const at = {};
  for (const command of ["fixtures", "validate"]) {
    at[command] = steps.findIndex((step) => packCheckRun(command).test(step));
    if (at[command] < 0) {
      problems.push(`no step runs pack-check.mjs ${command}`);
    } else if (SKIPS.test(steps[at[command]])) {
      problems.push(`the ${command} step can be skipped or allowed to fail`);
    }
  }
  // The validator reports every bun script node as a warning when bun is not
  // on PATH, and a runner has no bun of its own.
  const bun = steps.findIndex((step) => /^ {8}uses: oven-sh\/setup-bun@/mu.test(step));
  if (bun < 0 || SKIPS.test(steps[bun]) || bun > at.validate) {
    problems.push("no step puts bun on PATH before the validator");
  }
  return problems;
}

test("Keeps: ci.yml runs the fixtures and the validator in the required test job on windows-latest", () => {
  assert.deepEqual(ciProblems(readCi()), []);
});

test("the ci.yml guard sees a fixtures or validate step that is commented out, skipped or allowed to fail", () => {
  const ci = readCi();
  const fixturesRun = "        run: node archon-shared/scripts/pack-check.mjs fixtures";
  const validateStep = "      - name: Validate the workflows\n";
  const bunStep = "      - uses: oven-sh/setup-bun@";
  const runsOn = "    runs-on: windows-latest\n";
  for (const piece of [fixturesRun, validateStep, bunStep, runsOn]) {
    assert.equal(ci.split(piece).length, 2, `ci.yml holds ${JSON.stringify(piece)} once`);
  }
  const commentOut = (from) => ci.slice(0, ci.indexOf(from)) + ci.slice(ci.indexOf(from)).replace(/^(?=.)/gmu, "# ");
  const mutations = {
    "fixtures run line commented out": ci.replace(fixturesRun, `        # ${fixturesRun.trimStart()}`),
    "validate step commented out": commentOut(validateStep),
    "validate step under if: false": ci.replace(validateStep, `${validateStep}        if: false\n`),
    "validate step allowed to fail": ci.replace(validateStep, `${validateStep}        continue-on-error: true\n`),
    "job under if: false": ci.replace(runsOn, `${runsOn}    if: false\n`),
    "job on a self-hosted runner": ci.replace(runsOn, "    runs-on: [self-hosted, windows]\n"),
    "bun step removed": ci.replace(bunStep, "      - uses: actions/cache@"),
  };
  for (const [what, changed] of Object.entries(mutations)) {
    assert.notEqual(changed, ci, `the change for ${what} took effect`);
    assert.notDeepEqual(ciProblems(changed), [], what);
  }
});
