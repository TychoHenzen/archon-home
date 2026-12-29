// A review's plan gets correction rounds, and the script does the scanner
// bookkeeping no planner should be asked to count. Until 2026-12-27 one
// refused plan stopped the review: odd-assembly #36, #37 and #42 were parked
// over a missing risk text, a question 12 characters too long and one scanner
// id left out of a list (pbi-merge-work run 6114bc9b).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { findings, inputs } from "./review-io.mjs";
import { PLAN_ROUNDS, planOf, planRound, REFUSED_PLAN, savePlan } from "./review-plan.mjs";
import { thrownMessage } from "./review-steps.mjs";
import { yamlNode } from "./testing/nodes.mjs";
import { folded } from "./testing/prompt-text.mjs";
import { review } from "./testing/review-cli.mjs";

const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");
const HEAD = "0909090909090909090909090909090909090909";
const FILE = "plugins/dod-guard/skills/next-ticket/scripts/handoff-proof.test.mjs";
const OTHER = "plugins/dod-guard/skills/next-ticket/scripts/handoff-proof.mjs";
const BLOCK = "archon-pbi-review-plan/pbi-review-plan.yaml";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const stageOf = (dir) => readJson(join(dir, "stage-plan.json"));

// A review directory after prep: the pr-909 inputs, its slots and its one
// scanner violation, S1 in FILE. `more` adds violations prep did not find.
function planDir(t, more = []) {
  const dir = realpathSync(scratch(t, "pbi-review-plan-"));
  cpSync(FIXTURE, dir, { recursive: true });
  const good = readJson(join(dir, "plan.json"));
  rmSync(join(dir, "plan.json"));
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head: HEAD, root: dir }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  const files = inputs(dir);
  findings(["slots", files.diff, files.pbi, files.subIssues, `--out=${join(dir, "slots.json")}`]);
  findings(["violations", files.scan, files.diff, `--out=${join(dir, "violations.json")}`]);
  const violations = [...readJson(join(dir, "violations.json")), ...more];
  writeFileSync(join(dir, "violations.json"), JSON.stringify(violations));
  return { dir, good };
}

const written = (plan) => ({ outcome: "written", summary: "planned", payload: JSON.stringify(plan) });
const save = (dir, reply) => JSON.parse(savePlan({ dir }, reply));
const round = (dir) => JSON.parse(planRound({ dir }));

// The fixture's plan with `change` applied to the question `id`.
function changed(plan, id, change) {
  return plan.map((entry) => ({
    ...entry,
    questions: entry.questions.map((question) => (question.id === id ? change(question) : question)),
  }));
}

const violation = (id, file, line) => ({ id, file, line, rule: "line-length", severity: "high", message: "long" });

test("planOf reads the plan array out of the wrappers a model puts around it", () => {
  const plan = [{ slot: "criterion:1" }];
  const text = JSON.stringify(plan);
  assert.deepEqual(planOf(text), plan);
  assert.deepEqual(planOf(JSON.stringify({ plan })), plan);
  assert.deepEqual(planOf(JSON.stringify({ value: plan, Count: 1 })), plan, "PowerShell's wrapper");
  assert.deepEqual(planOf(JSON.stringify(text)), plan, "a plan encoded twice");
  const two = { plan, other: [] };
  assert.deepEqual(planOf(JSON.stringify(two)), two, "two arrays are left for check-plan to refuse");
  assert.throws(() => planOf("not json"), SyntaxError);
});

test("thrownMessage keeps the message of an uncaught error and drops its stack", () => {
  const stderr = [
    "file:///C:/pinned/scripts/lib/scanner-plan.mjs:92",
    "    throw new Error(`The review plan's scanner lists are refused; fix the plan: ${problems.join(\"; \")}`);",
    "          ^",
    "",
    "Error: The review plan's scanner lists are refused; fix the plan: question R7 omits S6 from mv.py",
    "    at requireScannerQuestions (file:///C:/pinned/scripts/lib/scanner-plan.mjs:92:11)",
    "    at ModuleJob.run (node:internal/modules/esm/module_job:561:25)",
    "",
    "Node.js v24.22.3",
  ].join("\n");
  const message = "The review plan's scanner lists are refused; fix the plan: question R7 omits S6 from mv.py";
  assert.equal(thrownMessage(stderr), message);
  assert.equal(thrownMessage("TypeError [ERR_X]: two\nlines\n    at x (y:1:1)"), "two lines");
  assert.equal(thrownMessage("fatal: not a git\n repository"), "fatal: not a git repository");
});

test("a refused plan goes back to a fresh planner with the refusal and the plan it refused", (t) => {
  const { dir, good } = planDir(t);
  assert.deepEqual(round(dir), { state: "run", correction: "" });
  const long = changed(good, "R1", (question) => ({ ...question, question: `${"Is it removed ".repeat(20)}?` }));
  const refused = save(dir, written(long));
  assert.deepEqual([refused.state, refused.round], ["redo", 1]);
  assert.match(refused.problem, /R1/u);
  assert.doesNotMatch(refused.problem, /node:internal|\bat file:/u, "no stack trace in the correction");
  assert.deepEqual(readJson(join(dir, REFUSED_PLAN)), long);
  assert.equal(existsSync(join(dir, "plan.json")), false);
  assert.deepEqual(round(dir), { state: "run", correction: refused.problem });

  const options = { dir, artifacts: dir, pack: dir, plugin: dir };
  review(["scope", "--phase=plan", ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)]);
  assert.equal(readJson(join(dir, "review-files.json")).previous_plan, join(dir, REFUSED_PLAN));

  const ready = save(dir, written(good));
  assert.deepEqual([ready.state, ready.round, ready.repairs], ["ready", 2, []]);
  assert.ok(ready.batches > 0 && ready.bodyBound > 0 && ready.commentBound > 0, JSON.stringify(ready));
  assert.equal(existsSync(join(dir, REFUSED_PLAN)), false);
  assert.deepEqual(round(dir), { state: "halt", correction: "" });
  assert.deepEqual(save(dir, written(long)), { state: "halt" }, "a ready plan is not replaced");
  assert.equal(stageOf(dir).state, "ready");
});

test("a plan refused on every round stops the review with the last refusal", (t) => {
  const { dir, good } = planDir(t);
  const bare = changed(good, "F1", ({ risk: _risk, ...question }) => question);
  for (let turn = 1; turn < PLAN_ROUNDS; turn += 1) {
    assert.deepEqual([save(dir, written(bare)).state, stageOf(dir).round], ["redo", turn]);
  }
  const last = save(dir, written(bare));
  assert.equal(last.state, "blocked");
  assert.match(last.blocked, new RegExp(`^the plan was refused ${PLAN_ROUNDS} times: .*F1`, "u"));
  assert.deepEqual(round(dir), { state: "halt", correction: "" });
});

test("a planner that returns no plan, or one that is not JSON, is asked again", (t) => {
  const { dir, good } = planDir(t);
  const none = save(dir, { outcome: "blocked", summary: "I could not read GitHub\nto verify the hold.", payload: "" });
  assert.equal(none.state, "redo");
  assert.equal(none.problem, "the planner returned no plan: I could not read GitHub to verify the hold.");
  assert.equal(existsSync(join(dir, REFUSED_PLAN)), false, "nothing to correct");
  const broken = save(dir, { outcome: "written", summary: "planned", payload: "[{" });
  assert.match(broken.problem, /^the planner's payload is not JSON: /u);
  const wrapped = save(dir, { outcome: "written", summary: "planned", payload: JSON.stringify({ plan: good }) });
  assert.deepEqual([wrapped.state, wrapped.round], ["ready", 3]);
  assert.deepEqual(readJson(join(dir, "plan.json")), good);
});

// Run 6114bc9b: "question R7 omits S6" parked odd-assembly #42.
test("a scanner id the planner left out of its file's check is added, not refused", (t) => {
  const { dir, good } = planDir(t, [violation("S2", FILE, 90)]);
  const saved = save(dir, written(good));
  assert.deepEqual([saved.state, saved.round], ["ready", 1]);
  assert.deepEqual(saved.repairs, [`question D1 now lists every violation of ${FILE}`]);
  const [check] = readJson(join(dir, "plan.json")).flatMap((entry) => entry.questions.filter(({ id }) => id === "D1"));
  assert.deepEqual(check.scanner, ["S1", "S2"]);
  assert.match(check.question, /S2 L90 line-length: long/u, "the check carries the added violation's evidence");
});

test("the last round settles a scanner list the planner still has wrong", (t) => {
  const { dir, good } = planDir(t, [violation("S2", OTHER, 12)]);
  const stray = changed(good, "D1", (question) => ({ ...question, scanner: ["S1", "S2"] }));
  for (let turn = 1; turn < PLAN_ROUNDS; turn += 1) {
    const refused = save(dir, written(stray));
    assert.equal(refused.state, "redo", JSON.stringify(refused));
    assert.match(refused.problem, /D1 lists S2, which is in /u);
  }
  const settled = save(dir, written(stray));
  assert.deepEqual([settled.state, settled.round], ["ready", PLAN_ROUNDS]);
  assert.deepEqual(settled.repairs, ["question D1 lost the scanner ids of other files"]);
});

test("plan-left keeps the loop going while a correction is owed, and a stopped review plans nothing", (t) => {
  const { dir, good } = planDir(t);
  const cli = fileURLToPath(new URL("./review.mjs", import.meta.url));
  const left = () => spawnSync(process.execPath, [cli, "plan-left", `--dir=${dir}`], { encoding: "utf8" }).status;
  assert.equal(left(), 0, "no plan stage yet");
  const bare = changed(good, "F1", ({ risk: _risk, ...question }) => question);
  review(["save-plan", `--dir=${dir}`], {}, JSON.stringify(written(bare)));
  assert.equal(left(), 1);
  review(["save-plan", `--dir=${dir}`], {}, JSON.stringify(written(good)));
  assert.equal(left(), 0);

  const stopped = planDir(t).dir;
  writeFileSync(join(stopped, "stage-prep.json"), JSON.stringify({ state: "blocked", blocked: "no diff" }));
  assert.deepEqual(round(stopped), { state: "halt", correction: "" });
  assert.deepEqual(save(stopped, written(good)), { state: "halt" });
  assert.equal(existsSync(join(stopped, "stage-plan.json")), false);
});

test("the planner block passes the hold's reason and the refusal to the planner's prompt", () => {
  const node = yamlNode(BLOCK, "plan");
  assert.ok(node.includes('note: "$INPUTS.note"'), "the note");
  assert.ok(node.includes('correction: "$plan-state.output.correction"'), "the correction");
  const prompt = folded("archon-pbi-review-plan/commands/plan.md");
  assert.match(prompt, /\$INPUTS\.note/u);
  assert.match(prompt, /\$INPUTS\.correction/u);
  assert.match(prompt, /`previous_plan`/u);
  assert.match(prompt, /never a reason to return `blocked`/u);
  const loop = yamlNode("archon-pbi-step/pbi-step.yaml", "review-plan");
  assert.match(loop, new RegExp(`max_iterations: ${PLAN_ROUNDS}\\n`, "u"), "one loop turn per planner round");
  assert.match(loop, /include: pbi-review-plan\n/u);
});

test("only the final plan round can remove an extra generated C# companion", (t) => {
  const { dir, good } = planDir(t);
  const slotsPath = join(dir, "slots.json");
  const source = "file:Game/Role.cs";
  const companion = source + ".uid";
  writeFileSync(slotsPath, JSON.stringify([...readJson(slotsPath), { slot: source, kind: "file", text: "Game/Role.cs" }]));
  const sourceRow = { slot: source, excluded: { lens: "review-pr-hygiene", reason: "No further issues to inspect" } };
  const full = [...good, sourceRow];
  const reply = written([...full, { ...sourceRow, slot: companion }]);
  assert.equal(save(dir, reply).state, "redo");
  assert.equal(save(dir, reply).state, "redo");
  const final = save(dir, reply);
  assert.equal(final.state, "ready", final.problem);
  assert.match(final.repairs.join(" "), /file:Game\/Role.cs.uid/u);
  assert.deepEqual(readJson(join(dir, "plan.json")), full);
});

test("the frozen Write-Off #242 replay keeps 45 slots, removes three UID rows and makes six batches", (t) => {
  const { dir } = planDir(t);
  const files = [
    "CLAUDE.md",
    "Core/Survival/DistressCall.cs",
    "Core/Survival/HealthCare.cs",
    "Core/Survival/HealthTunables.cs",
    "Core/Survival/Supplies.cs",
    "Core/Survival/SupplyReadout.cs",
    "Data/controls.json",
    "Data/health.json",
    "Data/survival.json",
    "Game/Bay/Bay.tscn",
    "Game/Bay/HealthDevKeys.cs",
    "Game/Bay/StationHealth.cs",
    "Game/Bay/StationRescue.cs",
    "Game/Bay/StationStores.cs",
    "Game/Bay/StoresDevKeys.cs",
    "Game/Hud/Hud.tscn",
    "Game/Hud/HudLayer.cs",
    "Game/Hud/ImpactNotice.cs",
    "Game/Player/EvaPlayer.cs",
    "Game/Player/EvaPlayer.tscn",
    "Game/Player/ToolBelt.cs",
    "Game/Smoke/BlowoutSmoke.cs",
    "Game/Smoke/HealthImpactSmoke.cs",
    "Game/Smoke/HealthImpactSmoke.tscn",
    "Game/Smoke/HealthSmoke.cs",
    "Game/Smoke/HealthSmoke.tscn",
    "Game/Smoke/LiveTankFireSmoke.cs",
    "UnitTests/Saves/SavedHealthTests.cs",
    "UnitTests/Support/Rescues.cs",
    "UnitTests/Survival/DistressCallTests.cs",
    "UnitTests/Survival/DistressNoticeTests.cs",
    "UnitTests/Survival/HealthCareTests.cs",
    "UnitTests/Survival/SupplyReadoutTests.cs",
    "tools/godot-capture/capture.gd",
    "tools/godot-capture/capture.mjs",
    "tools/godot-capture/health.json",
    "tools/godot-capture/testing/cases.mjs",
  ];
  const criteria = [
    "E1: New game displays Health 100 of 100.",
    "E2: Blowout takes health from 100 to 80.",
    "E3: Fire takes health from 100 to 90.",
    "E4: Treatment raises health from 60 to 85 and leaves 1 of 2.",
    "E5: Health 0 brings distress and rescue restores 50.",
    "E6: Save and load preserves health 60.",
    "E7: Heavy plate impact hurts; cable impact does not.",
    "Keeps: no instant game over, Tender list and prices, saved stores.",
  ];
  const slots = [
    ...files.map((file) => ({ slot: `file:${file}`, kind: "file", text: file })),
    ...criteria.map((text, index) => ({
      slot: `criterion:${index + 1}`,
      kind: "criterion",
      text,
    })),
  ];
  writeFileSync(join(dir, "slots.json"), JSON.stringify(slots));
  writeFileSync(join(dir, "violations.json"), "[]");

  const plan = slots.map(({ slot }, index) => ({
    slot,
    questions: [{
      id: `Q${index + 1}`,
      lens: ["review-pr-feature", "review-pr-design", "review-pr-reliability", "review-pr-hygiene"][index % 4],
      question: `What does this slot show for frozen Write-Off #242 row ${index + 1}?`,
      files: [slot.startsWith("file:") ? slot.slice(5) : files[0]],
      risk: `The change for frozen Write-Off #242 row ${index + 1} could fail its intended behavior.`,
    }],
  }));
  const companions = files.filter((file) => file.endsWith(".cs")).slice(0, 3).map((file) => ({
    ...plan.find(({ slot }) => slot === `file:${file}`).questions[0],
    slot: `file:${file}.uid`,
  }));
  const supplied = [...plan, ...companions];

  assert.equal(slots.length, 45);
  assert.equal(supplied.length, 48);
  assert.equal(save(dir, written(supplied)).state, "redo", "the first round remains strict");
  assert.equal(save(dir, written(supplied)).state, "redo", "the correction round remains strict");
  const final = save(dir, written(supplied));

  assert.equal(final.state, "ready", JSON.stringify(final));
  assert.equal(final.batches, 6);
  assert.deepEqual(final.repairs, companions.map(({ slot }) =>
    `removed untrusted generated companion slot ${slot}; its source slot remains`));
  assert.deepEqual(readJson(join(dir, "plan.json")), plan);
});
