import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { requireLensResult } from "./review-result-validation.mjs";

const verified = (slot) => ({ slot, status: "VERIFIED", evidence: "fixture evidence" });
const result = (slots) => ({ rulings: slots.map(verified), findings: [] });
const slots = (...names) => names.map((slot) => ({ slot }));

// The exact assigned and returned slot identities from the frozen Odd
// Assembly #55 run cf7ca48a, PR #77 head aad5698. Evidence text is irrelevant
// to the ownership defect; the test projection uses synthetic evidence only.
test("frozen #55 hygiene response omits eight assigned slots and adds an unassigned one", () => {
  const fixture = JSON.parse(readFileSync(new URL("./testing/review-77-hygiene-slots.json", import.meta.url), "utf8"));
  assert.equal(fixture.assigned.length, 104);
  assert.equal(fixture.returned.length, 97);
  assert.equal(new Set(fixture.returned).size, 97);
  const brief = slots(...fixture.assigned);
  const missing = fixture.assigned.filter((slot) => !fixture.returned.includes(slot));
  assert.equal(missing.length, 8);
  assert.throws(() => requireLensResult(result(fixture.returned), brief), (error) => {
    assert.match(error.message, /file:scripts\/test_checks_shared\.py.*not assigned/u);
    for (const slot of missing) assert.ok(error.message.includes(`missing ruling for slot ${slot}`));
    return true;
  });
  assert.doesNotThrow(() => requireLensResult(result(fixture.assigned), brief));
});

test("result requires one evidenced ruling per assigned slot, with no extras or duplicates", () => {
  const brief = slots("file:a", "criterion:1");
  assert.throws(() => requireLensResult({ rulings: [] }, brief), /needs a findings array/u);
  assert.throws(() => requireLensResult(result(["file:a", "file:a"]), brief), /duplicate ruling.*missing ruling/u);
  assert.throws(() => requireLensResult({ ...result(["file:a"]), rulings: [{ slot: "file:a", status: "UNKNOWN" }] },
    brief), /unknown status/u);
  assert.throws(() => requireLensResult({ rulings: [{ slot: "file:a", status: "VERIFIED", evidence: " " }],
    findings: [] }, brief), /needs evidence/u);
  assert.doesNotThrow(() => requireLensResult(result(["criterion:1", "file:a"]), brief));
});

test("findings require owned FINDING rulings and all required evidence fields", () => {
  const slot = "file:a";
  const brief = slots(slot);
  const ruling = { ...verified(slot), status: "FINDING" };
  const finding = {
    slot, severity: "MAJOR", file: "a", line: 1, problem: "problem", impact: "impact", requirement: "requirement",
    correction: "correction", rootCause: "cause", evidence: "evidence",
  };
  assert.throws(() => requireLensResult({ rulings: [ruling], findings: [] }, brief), /no finding naming that slot/u);
  assert.throws(() => requireLensResult({ rulings: [ruling], findings: [{ ...finding, slot: "file:b" }] },
    brief), /not assigned to this lens/u);
  assert.throws(() => requireLensResult({ rulings: [verified(slot)], findings: [finding] },
    brief), /not ruled FINDING/u);
  assert.throws(() => requireLensResult({ rulings: [ruling], findings: [{ ...finding, line: 0, evidence: "" }] },
    brief), /needs evidence, line/u);
  assert.doesNotThrow(() => requireLensResult({ rulings: [ruling], findings: [finding] }, brief));
});
