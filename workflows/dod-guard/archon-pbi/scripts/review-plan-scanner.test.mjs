import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PLAN_ROUNDS } from "./review-plan.mjs";
import { FILE, OTHER, readJson, planDir, written, save, changed, violation } from "./testing/review-plan-fixture.mjs";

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

test("only the final plan round can remove an extra generated C# companion", (t) => {
  const { dir, good } = planDir(t);
  const slotsPath = join(dir, "slots.json");
  const source = "file:Game/Role.cs";
  const companion = source + ".uid";
  const authorizedSlots = [...readJson(slotsPath), {
    slot: source,
    kind: "file",
    text: "Game/Role.cs",
  }];
  writeFileSync(slotsPath, JSON.stringify(authorizedSlots));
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
