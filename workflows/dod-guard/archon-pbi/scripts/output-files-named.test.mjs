// E8, and the nodes E5 names: archon validate warns when a node holds a bare
// `$node.output`, and a session's output reaches a script's command line
// through a variable as well. The nodes that take a session's or the
// resolver's output assign it whole, and use the variable only to write the
// file the script reads (archon-home #123).
import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERVIEW, REFINE, STEP, TASK, TDD } from "./testing/long-output.mjs";
import { bashOf } from "./testing/nodes.mjs";

const NAMED = [
  [STEP, "fit"],
  [STEP, "review"],
  [STEP, "keep-resolve"],
  [STEP, "render-finish"],
  [TASK, "record"],
  [TDD, "check"],
  [INTERVIEW, "settle"],
  [REFINE, "settle"],
];

const OUTPUT = /\$[A-Za-z][\w-]*\.output/u;
const BARE = /^[a-z_]+=\$[A-Za-z][\w-]*\.output(?:\.\w+)*$/u;
const WHOLE = /^([a-z_]+)=\$[A-Za-z][\w-]*\.output$/u;

test("no named node passes an output as an argument or a bare word", () => {
  for (const [file, id] of NAMED) {
    const lines = bashOf(file, id).split("\n");
    const where = `${file} ${id}`;
    for (const line of lines.filter((text) => OUTPUT.test(text))) {
      assert.match(line, BARE, `${where}: ${line}`);
    }
    const whole = lines.flatMap((line) => WHOLE.exec(line)?.[1] ?? []);
    assert.ok(whole.length > 0, `${where} assigns no whole output`);
    for (const name of whole) {
      const use = new RegExp(`\\$${name}\\b`, "u");
      const uses = lines.filter((line) => use.test(line));
      assert.ok(uses.length > 0, `${where} never uses ${name}`);
      const written = new RegExp(
        `^printf '%s' "\\$${name}" > "\\$[A-Za-z_]+/[^"]+"$`,
        "u",
      );
      for (const line of uses) {
        assert.match(line, written, `${where}: ${line}`);
      }
    }
  }
});
