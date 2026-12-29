import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { PACK, REPO, NOW, admitted, bind, layout } from "./dispatch-test-support.mjs";
import { checkCommand, shortOfRoom } from "./dispatch-room.mjs";
import { fireCommand, planCommand, preflightCommand, previewPick, reportCommand } from "./dispatch.mjs";

test("preflight names the repository and makes the run's folder", (t) => {
  const { dir } = layout(t);
  const out = JSON.parse(preflightCommand({ dir }, { repositoryFor: () => REPO }));
  assert.deepEqual(out, { repository: REPO });
  assert.ok(existsSync(join(dir, "dispatch")));
});

test("previewPick runs the stage's own pick with --pick-only=true and its limit", (t) => {
  const { dir } = layout(t);
  const calls = [];
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    return { status: 0, stdout: JSON.stringify({ state: "preview", issue: 4, reason: "Todo" }), stderr: "" };
  };
  const build = { name: "build", workflow: "pbi-build-queue", limit: "merge_limit", inputs: { flow: "spec" } };
  const said = previewPick(build, { repository: REPO, dir, pack: PACK, run });
  assert.deepEqual(said, { state: "preview", issue: 4, reason: "Todo" });
  const args = calls[0].args;
  assert.ok(args[0].endsWith(join("archon-pbi", "scripts", "pbi.mjs")));
  assert.deepEqual(args.slice(1, 4), ["pick", "--queue=build", "--workflow=pbi-build-queue"]);
  assert.ok(args.includes("--pick-only=true"));
  assert.ok(args.includes("--merge-limit=3"));
  assert.ok(args.includes("--flow=spec"));
  assert.ok(args.includes(`--repository=${REPO}`));
  assert.equal(calls[0].options.cwd, process.cwd());
});

test("previewPick passes a limit only to the queue that has one, and the plan flow by default", (t) => {
  const { dir } = layout(t);
  const seen = [];
  const run = (file, args) => {
    seen.push(args);
    return { status: 0, stdout: "{\"state\":\"idle\",\"issue\":null,\"reason\":\"\"}", stderr: "" };
  };
  const seams = { repository: REPO, dir, pack: PACK, run };
  previewPick({ name: "merge", workflow: "pbi-merge-queue", inputs: {} }, seams);
  previewPick({ name: "refine", workflow: "pbi-refine-queue", limit: "todo_limit", inputs: {} }, seams);
  assert.ok(!seen[0].some((arg) => arg.includes("-limit")));
  assert.ok(seen[0].includes("--flow=plan"));
  assert.ok(seen[1].includes("--todo-limit=8"));
});

test("previewPick throws the last line of a failed pick's stderr", (t) => {
  const { dir } = layout(t);
  const run = () => ({ status: 2, stdout: "", stderr: "pbi.mjs: first\npbi.mjs: --flow must be plan or spec" });
  const merge = { name: "merge", workflow: "pbi-merge-queue", inputs: {} };
  assert.throws(() => previewPick(merge, { repository: REPO, dir, pack: PACK, run }), /--flow must be plan or spec/u);
});

test("plan writes what it chose and lists the stages to fire", (t) => {
  const { triggers, state, dir } = layout(t);
  const preview = (stage) => ({ state: "preview", issue: 8, reason: `${stage.name} root` });
  const out = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(out.fire, ["merge"]);
  assert.match(out.reason, /merge fire: #8 waits for it; metrics wait: first seen/u);
  const saved = JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8"));
  assert.deepEqual(saved.remember, ["metrics"]);
  assert.equal(saved.decisions.length, 2);
});

test("plan starts nothing and previews nothing while the machine is short of room", (t) => {
  const { triggers, state, dir } = layout(t);
  mkdirSync(join(dir, "dispatch"));
  writeFileSync(join(dir, "dispatch", "room.json"), JSON.stringify({ short: "low on disk" }));
  const preview = () => assert.fail("a pick was previewed");
  const out = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(out, { fire: [], reason: "merge skip: low on disk; metrics skip: low on disk" });
  const saved = JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8"));
  assert.deepEqual(saved.remember, []);
});

test("E1: a memory timeout leaves planning successful and a healthy next run starts the due queue", (t) => {
  const { triggers, state, dir } = layout(t);
  rmSync(join(triggers, "o-merge.json"));
  bind(triggers, "o-refine", "pbi-refine-queue", { inputs: { flow: "spec" } });
  const timeout = Object.assign(new Error("powershell.exe timed out"), { code: "ETIMEDOUT" });
  checkCommand(
    { dir, repository: REPO },
    {
      freeMb: 20_000,
      readMemory: () => {
        throw timeout;
      },
      state,
      now: NOW,
      start: () => assert.fail("no disk alert"),
    },
  );
  const preview = () => ({ state: "preview", issue: 8, reason: "Todo" });
  const held = JSON.parse(planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }));
  assert.deepEqual(held.fire, []);
  assert.match(shortOfRoom(dir), /timed out.*next scheduled run/u);
  fireCommand({ dir, repository: REPO }, { state, now: NOW, run: () => assert.fail("no stage starts") });
  const idle = JSON.parse(reportCommand({ dir }));
  assert.equal(idle.state, "idle");
  assert.match(idle.reason, /started no stage/u);
  assert.match(idle.reason, /timed out/u);

  checkCommand({ dir, repository: REPO }, { freeMb: 20_000, readMemory: () => 2048, state, now: NOW + 900_000 });
  const healthy = JSON.parse(
    planCommand({ dir, repository: REPO }, { triggers, state, now: NOW + 900_000, pack: PACK, preview }),
  );
  assert.deepEqual(healthy.fire, ["refine"]);
  const fired = JSON.parse(
    fireCommand(
      { dir, repository: REPO },
      { state, now: NOW + 900_000, run: () => ({ status: 0, stdout: admitted, stderr: "" }) },
    ),
  );
  assert.deepEqual(fired.fired.map(({ stage, status }) => [stage, status]), [["refine", "admitted"]]);
});

test("E2: a missing memory reading reports an idle deferral and starts no stage", (t) => {
  const { triggers, state, dir } = layout(t);
  checkCommand({ dir, repository: REPO }, { freeMb: 20_000, readMemory: () => null, state, now: NOW });
  const preview = () => assert.fail("a missing memory reading must not preview a stage");
  const planned = JSON.parse(
    planCommand({ dir, repository: REPO }, { triggers, state, now: NOW, pack: PACK, preview }),
  );
  assert.deepEqual(planned.fire, []);
  assert.match(planned.reason, /did not report available commit memory/u);
  assert.match(planned.reason, /next scheduled run/u);
  const fired = JSON.parse(
    fireCommand({ dir, repository: REPO }, { state, now: NOW, run: () => assert.fail("no stage starts") }),
  );
  assert.deepEqual(fired.fired, []);
  const report = JSON.parse(reportCommand({ dir }));
  assert.equal(report.state, "idle");
  assert.match(report.reason, /did not report available commit memory/u);
  assert.match(report.reason, /next scheduled run/u);
});

test("plan narrows to the stages the stages input lists, and fails when no binding is here", (t) => {
  const { triggers, state, dir } = layout(t);
  const preview = () => ({ state: "idle", issue: null, reason: "idle" });
  const seams = { triggers, state, now: NOW, pack: PACK, preview };
  const out = JSON.parse(planCommand({ dir, repository: REPO, stages: "metrics" }, seams));
  assert.deepEqual(out.fire, []);
  assert.equal(JSON.parse(readFileSync(join(dir, "dispatch", "plan.json"), "utf8")).decisions.length, 1);
  const empty = scratch(t);
  assert.throws(() => planCommand({ dir, repository: REPO }, { ...seams, triggers: empty }), /no binding/u);
});
