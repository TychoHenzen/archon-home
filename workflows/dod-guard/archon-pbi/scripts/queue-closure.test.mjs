import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { closure, takeSnapshot } from "./closure-run.mjs";
import { fake, say } from "./testing/closure-fake.mjs";

test(
  "a Project snapshot that GitHub's server failed with 504 on every try " +
    "says so and names the read",
  () => {
    const line = "closure snapshot failed: closure snapshot read failed: " +
      "graphql repository.projectsV2: gh: HTTP 504";
    const args = ["snapshot", "--repository=o/r", "--output=s.json"];
    const said = "GitHub's server failed with HTTP 504 while the closure " +
      "snapshot read the Project";

    assert.throws(() => closure([...args, say(line)], fake), ({ message }) => {
      assert.ok(message.startsWith(said), message);
      assert.ok(message.includes(`(${line})`), message);
      return true;
    });
  },
);

test(
  "a Project snapshot that failed for any other reason throws closure's " +
    "own failure as it was",
  () => {
    const line = "closure snapshot failed: closure snapshot read failed: " +
      "repos/o/r/issues/5: gh: Server Error (HTTP 500)";
    const args = ["snapshot", "--repository=o/r", "--output=s.json"];

    assert.throws(() => closure([...args, say(line)], fake), (error) => {
      assert.match(error.message, /^Command failed: /u);
      assert.ok(error.message.endsWith(`\n${line}\n`), error.message);
      assert.equal(error.status, 1);
      return true;
    });
  },
);

test("a closure command that writes keeps its own failure, 502 or not", () => {
  const line = "closure apply failed: closing #5: gh: Server Error (HTTP 502)";
  const args = ["apply", "--snapshot=s.json", say(line)];

  assert.throws(() => closure(args, fake), /^Error: Command failed: /u);
});

test("a closure command that succeeds returns its stdout", () => {
  const plan = closure(["plan", "--snapshot=s.json"], fake);
  assert.equal(plan, '{"closes":[]}\n');
});

test("the first queue snapshot creates its artifact subdirectory", (t) => {
  const root = mkdtempSync(join(tmpdir(), "archon-snapshot-dir-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "pbi");
  const calls = [];
  const seams = {
    epics: () => [],
    run: (_node, [_script, verb, ...args]) => {
      calls.push(verb);
      const output = args.find((arg) => arg.startsWith("--output=")).slice(9);
      const temporary = `${output}.partial-${process.pid}`;
      writeFileSync(temporary, "{}");
      renameSync(temporary, output);
      return "{}\n";
    },
  };
  assert.deepEqual(takeSnapshot({ queue: "refine", repository: "o/r", dir }, seams), { epics: [] });
  assert.deepEqual(takeSnapshot({ queue: "refine", repository: "o/r", dir }, seams), { epics: [] });
  assert.deepEqual(calls, ["snapshot", "annotate", "snapshot", "annotate"]);
});