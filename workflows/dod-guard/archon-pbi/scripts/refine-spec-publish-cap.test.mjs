import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";
import { apply } from "./refine-spec.mjs";
import { valid, prepareArtifacts } from "./testing/refine-spec-fixture.mjs";

for (const { run, generatedLength } of [
  { run: "a8feeb54", generatedLength: 10987 },
  { run: "0561c627", generatedLength: 8126 },
]) {
  test(`archived ${run} over-cap proposal preserves the validator refusal and makes no edit`, (t) => {
    const { artifacts } = prepareArtifacts(t, []);
    const proposal = `${valid}\n${"x".repeat(generatedLength - valid.length - 1)}`;
    assert.equal(proposal.length, generatedLength);
    writeFileSync(join(artifacts, "refined-spec.md"), proposal);
    let calls = 0;
    assert.throws(() => apply({
      repository: "owner/repo", issue: "12", dir: artifacts, dodGuard: DOD_GUARD,
    }, () => { calls++; throw new Error("must not contact GitHub"); }),
    /over the 8000-character cap.*Nothing was posted/u);
    assert.equal(calls, 0);
  });
}
