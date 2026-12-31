import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { apply } from "./refine-spec.mjs";
import { prepareArtifacts, valid } from "./testing/refine-spec-fixture.mjs";

const withoutRequest = valid.replace(/## Request\n\n> Keep the queue reliable\.\n\n/u, "");
const original = withoutRequest.replace("Maintainers can refine issues and read failures.", "The owner's exact words.");
const scope = "- [ ] The player can click real controls; no input leaks behind a modal.";

function prepared(t, over = {}) {
  const { artifacts, dodGuard } = prepareArtifacts(t, []);
  const input = over.original ?? original;
  const candidate = over.candidate ?? withoutRequest;
  const file = join(artifacts, "refined-spec.md");
  writeFileSync(file, candidate);
  writeFileSync(join(artifacts, "refinement-input.json"), JSON.stringify({ body: input, refineRequests: [] }));
  const state = { body: over.live ?? input, writes: [], reads: 0 };
  const runGh = (args) => {
    if (args[1] === "edit") {
      state.writes.push(args.at(-1));
      state.body = readFileSync(args.at(-1), "utf8");
      return "";
    }
    state.reads++;
    return JSON.stringify({ body: state.body });
  };
  const publish = () => apply({ repository: "owner/repo", issue: "12", dir: artifacts, dodGuard }, runGh);
  return { artifacts, file, state, candidate, publish };
}

test("preseeded spec missing Request preserves exact original and publishes only the restored copy", (t) => {
  const { artifacts, file, state, candidate, publish } = prepared(t);
  assert.equal(JSON.parse(publish()).outcome, "advanced");
  assert.deepEqual(state.writes, [join(artifacts, "refined-spec.restored-request.md")]);
  const quoted = original.split("\n").map((line) => `> ${line}`).join("\n");
  assert.ok(state.body.includes(`## Request\n\n${quoted}\n\n## Goal`));
  assert.equal(readFileSync(file, "utf8"), candidate);
  assert.equal(state.reads, 2);
});

test("a previous Request is retained exactly rather than requoting the whole refined spec", (t) => {
  const { state, publish } = prepared(t, { original: valid });
  publish();
  assert.equal(state.body, valid);
});

test("lost original acceptance or moved issue body stops before any publication", async (t) => {
  for (const [name, over, pattern] of [
    ["scope", { original: original.replace("## Out of scope", `${scope}\n\n## Out of scope`) },
      /lost prepared acceptance/u],
    ["moved", { live: "Owner changed the request" }, /issue body changed/u],
    ["missing source", { original: "" }, /prepared body is absent/u],
    ["other heading", { candidate: withoutRequest.replace("## Out of scope", "## Other") }, /needs ## Out of scope/u],
  ]) {
    await t.test(name, (subtest) => {
      const { state, publish } = prepared(subtest, over);
      assert.throws(publish, pattern);
      assert.deepEqual(state.writes, []);
    });
  }
});

test("retry after the exact repaired body reached GitHub safely reuses the same result", (t) => {
  const { state, publish } = prepared(t);
  publish();
  const first = state.body;
  assert.equal(JSON.parse(publish()).outcome, "advanced");
  assert.equal(state.body, first);
});
