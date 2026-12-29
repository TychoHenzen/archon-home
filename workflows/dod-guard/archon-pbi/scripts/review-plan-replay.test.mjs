import assert from "node:assert/strict";
import { cpSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dodGuardPath } from "../../archon-shared/scripts/dod-guard.mjs";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { findings, inputs } from "./review-io.mjs";
import { savePlan } from "./review-plan.mjs";

const FIXTURE = dodGuardPath("skills/review-pr/scripts/fixtures/pr-909/");

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function planDir(t) {
  const dir = realpathSync(scratch(t, "pbi-review-plan-"));
  cpSync(FIXTURE, dir, { recursive: true });
  const planPath = join(dir, "plan.json");
  rmSync(planPath);
  const head = "0909090909090909090909090909090909090909";
  writeFileSync(join(dir, "brief.json"), JSON.stringify({ head, root: dir }));
  writeFileSync(join(dir, "stage-prep.json"), JSON.stringify({ state: "ready" }));
  const files = inputs(dir);
  findings(["slots", files.diff, files.pbi, files.subIssues, `--out=${join(dir, "slots.json")}`]);
  findings(["violations", files.scan, files.diff, `--out=${join(dir, "violations.json")}`]);
  writeFileSync(join(dir, "violations.json"), "[]");
  return dir;
}

const written = (plan) => ({ outcome: "written", summary: "planned", payload: JSON.stringify(plan) });
const save = (dir, plan) => JSON.parse(savePlan({ dir }, written(plan)));

test("the frozen Write-Off #242 replay keeps 45 slots, removes three UID rows and makes six batches", (t) => {
  const dir = planDir(t);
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
  assert.equal(save(dir, supplied).state, "redo", "the first round remains strict");
  assert.equal(save(dir, supplied).state, "redo", "the correction round remains strict");
  const final = save(dir, supplied);

  assert.equal(final.state, "ready", JSON.stringify(final));
  assert.equal(final.batches, 6);
  assert.deepEqual(final.repairs, companions.map(({ slot }) =>
    `removed untrusted generated companion slot ${slot}; its source slot remains`));
  assert.deepEqual(readJson(join(dir, "plan.json")), plan);
});
