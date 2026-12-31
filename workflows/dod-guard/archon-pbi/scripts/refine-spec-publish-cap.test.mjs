import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";
import { apply } from "./refine-spec.mjs";
import { valid, prepareArtifacts } from "./testing/refine-spec-fixture.mjs";

test("an over-cap proposal preserves the actionable pinned validator result and makes no edit", (t) => {
  const { artifacts } = prepareArtifacts(t, []);
  writeFileSync(join(artifacts, "refined-spec.md"), `${valid}\n${"x".repeat(8000)}`);
  let calls = 0;
  assert.throws(() => apply({
    repository: "owner/repo", issue: "12", dir: artifacts, dodGuard: DOD_GUARD,
  }, () => { calls++; throw new Error("must not contact GitHub"); }),
  /over the 8000-character cap.*Nothing was posted/u);
  assert.equal(calls, 0);
});
