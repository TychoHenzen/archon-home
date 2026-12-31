import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";
import { apply } from "./refine-spec.mjs";
import { prepareArtifacts } from "./testing/refine-spec-fixture.mjs";

for (const archivedRun of [
  {
    run: "a8feeb54-c633-4461-a82a-5bf5f8ddd872",
    sourceLength: 5762,
    sourceHash: "6099822e5243ffa1ed50a65de65e00c5aa26c27f9a05992510e38450bbb18799",
    generatedLength: 10987,
    generatedHash: "fd3e8efbadc12e99988f2e45c51ebfe7f823c1bea9de95cefea7501ca685c9e0",
  },
  {
    run: "0561c627-1b65-408a-a43f-545855590487",
    sourceLength: 7793,
    sourceHash: "423ffb19848ab1b6cdde649d4dc5e18a4eec3e3dd1a95df419951c75f7ba982c",
    generatedLength: 8126,
    generatedHash: "900761a684b31913663ae27f0e0ff9a2d8733e64d10e1f0b0f4d5f51b591e740",
  },
]) {
  const { run, sourceLength, sourceHash, generatedLength, generatedHash } = archivedRun;
  test(`archived ${run} over-cap proposal preserves its source and makes no provider edits`, (t) => {
    const fixtureDirectory = fileURLToPath(new URL(
      `./testing/fixtures/refine-spec-archived-runs/${run}/`,
      import.meta.url,
    ));
    const archivedInput = readFileSync(join(fixtureDirectory, "refinement-input.json"));
    const archivedSpec = readFileSync(join(fixtureDirectory, "refined-spec.md"));
    const original = JSON.parse(archivedInput.toString("utf8"));
    const proposal = archivedSpec.toString("utf8");

    assert.equal(original.body.length, sourceLength);
    assert.equal(createHash("sha256").update(archivedInput).digest("hex"), sourceHash);
    assert.equal(proposal.length, generatedLength);
    assert.equal(createHash("sha256").update(archivedSpec).digest("hex"), generatedHash);

    const { artifacts } = prepareArtifacts(t, []);
    writeFileSync(join(artifacts, "refinement-input.json"), archivedInput);
    writeFileSync(join(artifacts, "refined-spec.md"), archivedSpec);
    let providerCalls = 0;
    assert.throws(
      () => apply(
        { repository: "owner/repo", issue: "12", dir: artifacts, dodGuard: DOD_GUARD },
        () => { providerCalls++; throw new Error("must not contact GitHub"); },
        () => { providerCalls++; throw new Error("must not contact GitHub"); },
      ),
      (error) => {
        assert.match(error.message, new RegExp(`${generatedLength} characters`));
        assert.match(error.message, /over the 8000-character cap/u);
        assert.match(error.message, /Nothing was posted/u);
        return true;
      },
    );
    assert.equal(providerCalls, 0);
    assert.deepEqual(readFileSync(join(artifacts, "refinement-input.json")), archivedInput);
    assert.equal(JSON.parse(readFileSync(join(artifacts, "refinement-input.json"), "utf8")).body, original.body);
  });
}
