// No prompt of a pbi workflow names the owner's dod-guard checkout (#74):
// each names the run's root, and hands the run's folder to any pack script
// it starts, because a session has no ARTIFACTS_DIR of its own and a pack
// script would read the owner's checkout without it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OWNER_DOD_GUARD } from "../../archon-shared/scripts/dod-guard.mjs";

const PACK = fileURLToPath(new URL("../../", import.meta.url));
const ROOT = "plugin root for this run is `$INPUTS.dod_guard`";
const HANDS_RUN = /ARTIFACTS_DIR="\$ARTIFACTS_DIR" node "\$PACK_DIR\//u;
const read = (path) =>
  readFileSync(join(PACK, path), "utf8").replaceAll("\r\n", "\n");

// Every command prompt of the pbi workflows, as a path under the pack.
function prompts() {
  const folders = readdirSync(PACK)
    .filter((name) => name.startsWith("archon-pbi-"))
    .map((name) => `${name}/commands`)
    .filter((folder) => existsSync(join(PACK, folder)));
  return folders.flatMap((folder) =>
    readdirSync(join(PACK, folder)).map((file) => `${folder}/${file}`),
  );
}

// What is wrong with one prompt, or [] when nothing is.
function problemsOf(text) {
  const rootless = text.includes("archon-pbi/stage-rules.md") &&
    !text.includes(ROOT);
  const scripts = text.split("\n")
    .filter((line) => line.includes('node "$PACK_DIR/'))
    .filter((line) => !HANDS_RUN.test(line));
  return [
    ...(text.includes(OWNER_DOD_GUARD) ? ["names the owner's checkout"] : []),
    ...(rootless ? ["names no plugin root"] : []),
    ...scripts.map((line) => `hands no run folder to: ${line.trim()}`),
  ];
}

test("E1: no pbi prompt names the owner's dod-guard checkout", () => {
  const paths = prompts();
  assert.ok(paths.length > 0, "no prompt found");
  const found = paths.flatMap((path) =>
    problemsOf(read(path)).map((problem) => `${path} ${problem}`),
  );
  assert.deepEqual(found, []);
  const rules = read("archon-pbi/stage-rules.md");
  const named = rules.split(OWNER_DOD_GUARD).length - 1;
  assert.equal(named, 1, "stage-rules names it only as the default");
});

// A session gets no temp folder of its own, and one that is told of none
// makes a folder in the owner's home, which nothing cleans up.
test("every prompt that follows the stage rules names the scratch folder", () => {
  const paths = readdirSync(PACK)
    .map((name) => `${name}/commands`)
    .filter((folder) => existsSync(join(PACK, folder)))
    .flatMap((folder) =>
      readdirSync(join(PACK, folder)).map((file) => `${folder}/${file}`),
    )
    .filter((path) => read(path).includes("stage-rules.md"));
  assert.ok(paths.length > 0, "no prompt found");
  const silent = paths.filter(
    (path) => !read(path).includes("scratch folder is `$ARTIFACTS_DIR/scratch`"),
  );
  assert.deepEqual(silent, []);
});
