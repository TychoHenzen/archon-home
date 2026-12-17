import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { gather } from "./collect.mjs";
import { openHousekeeping } from "./housekeeping.mjs";
import { decided, record, recordComment } from "./testing/comments.mjs";
import { fakeGitHub } from "./testing/github.mjs";

test("gather takes undecided records from trusted comments and names settled and damaged issues", () => {
  const comments = {
    12: [recordComment(100, 12, [record("A"), { ...record("B"), decision: decided }]), { ...recordComment(101, 12, [record("C")]), author_association: "NONE" }],
    15: [recordComment(200, 15, [{ ...record("D"), decision: decided }])],
    18: [{ id: 300, author_association: "OWNER", body: "## Discoveries\n\n<!-- pbi-discoveries -->\n\nno block" }],
  };
  const found = gather(fakeGitHub({ comments, labelled: [18, 15, 12] }).run, { repository: "o/r" });
  assert.deepEqual(
    found.records.map(({ ref, title, run }) => [ref, title, run]),
    [["12/100/0", "A", "run-100"]],
  );
  assert.deepEqual(found.settled, [15]);
  assert.match(found.damaged[0], /^#18 comment 300: its records block is missing/u);
});

test("collect finds a repository's open combined housekeeping issues, oldest first", () => {
  assert.deepEqual(openHousekeeping(fakeGitHub({ housekeeping: { "o/r": [61, 52] } }).run, "o/r"), [52, 61]);
  assert.deepEqual(openHousekeeping(fakeGitHub().run, "o/r"), []);
});

// Both counts are read before anything else, so a bad value stops collect
// before it reads the Project or any comment.
test("collect wants --waiting-limit and --limit as whole numbers above 0", (t) => {
  const cwd = scratch(t);
  const script = fileURLToPath(new URL("./discovery.mjs", import.meta.url));
  const collect = (...args) => spawnSync(process.execPath, [script, "collect", "--repository=o/r", `--dir=${cwd}`, ...args], { cwd, encoding: "utf8" });
  assert.match(collect().stderr, /--waiting-limit must be a whole number above 0, not undefined/u);
  assert.match(collect("--waiting-limit=-1").stderr, /--waiting-limit must be a whole number above 0, not -1/u);
  assert.match(collect("--waiting-limit=16", "--limit=0").stderr, /--limit must be a whole number above 0, not 0/u);
});
