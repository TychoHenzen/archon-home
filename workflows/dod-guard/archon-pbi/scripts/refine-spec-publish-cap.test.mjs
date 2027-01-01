import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";
import { apply, prepare } from "./refine-spec.mjs";
import { prepareArtifacts } from "./testing/refine-spec-fixture.mjs";

// Only the original issue body and generated specification are retained.
const historical = [
  {
    run: "a8feeb54-c633-4461-a82a-5bf5f8ddd872",
    sourceLength: 5762,
    sourceHash: "824fc74ef99eb9ec4ad76bddea0a2549f1fc22059363e0424d15a0ec74b70d73",
    quoteLength: 433,
    generatedLength: 10987,
    generatedHash: "fd3e8efbadc12e99988f2e45c51ebfe7f823c1bea9de95cefea7501ca685c9e0",
  },
  {
    run: "0561c627-1b65-408a-a43f-545855590487",
    sourceLength: 7793,
    sourceHash: "57c9c6ca3f62cc6075ce7131b2a3e26d9c1af46f760ed18459245535d38ec73b",
    quoteLength: 551,
    generatedLength: 8126,
    generatedHash: "900761a684b31913663ae27f0e0ff9a2d8733e64d10e1f0b0f4d5f51b591e740",
  },
];
const sha = (value) => createHash("sha256").update(value).digest("hex");
const target = { repository: "owner/repo", issue: "12", dodGuard: DOD_GUARD };

function readArchive(record) {
  const root = new URL(`./testing/fixtures/refine-spec-archived-runs/${record.run}/`, import.meta.url);
  const input = JSON.parse(readFileSync(new URL("refinement-input.json", root), "utf8"));
  const spec = readFileSync(new URL("refined-spec.md", root));
  assert.deepEqual(input, { body: input.body, comments: [], labels: [] });
  assert.equal(input.body.length, record.sourceLength);
  assert.equal(sha(input.body), record.sourceHash);
  assert.equal(spec.toString("utf8").length, record.generatedLength);
  assert.equal(sha(spec), record.generatedHash);
  return { input, spec };
}

function prepareSource(t, input) {
  const { artifacts } = prepareArtifacts(t, []);
  const source = prepare(
    { ...target, dir: artifacts, repo: process.cwd() },
    () => JSON.stringify(input),
    () => ({ ok: true, requests: [] }),
  );
  return { artifacts, source };
}

function assertCapRefusal(artifacts, generatedLength) {
  let providerCalls = 0;
  const refuseProvider = () => { providerCalls++; throw new Error("must not contact GitHub"); };
  assert.throws(
    () => apply({ ...target, dir: artifacts }, refuseProvider, refuseProvider),
    (error) => {
      assert.match(error.message, new RegExp(`${generatedLength} characters`));
      assert.match(error.message, /over the 8000-character cap/u);
      assert.match(error.message, /Nothing was posted/u);
      return true;
    },
  );
  assert.equal(providerCalls, 0);
}

for (const record of historical) {
  test(`archived ${record.run} preserves exact source and refuses over-cap edits`, (t) => {
    const { input, spec } = readArchive(record);
    const { artifacts, source } = prepareSource(t, input);
    const prepared = readFileSync(source);
    const result = JSON.parse(prepared.toString("utf8"));
    assert.equal(result.body, input.body);
    assert.equal(result.requestQuote.length, record.quoteLength);
    assert.deepEqual(result.comments, []);
    writeFileSync(join(artifacts, "refined-spec.md"), spec);
    assertCapRefusal(artifacts, record.generatedLength);
    assert.deepEqual(readFileSync(source), prepared);
  });
}
