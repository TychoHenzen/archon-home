import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { evidenceAt } from "./render-evidence.mjs";

test("the render judge can read this issue’s Markdown and PNGs, not arbitrary paths", (t) => {
  const artifacts = scratch(t);
  const render = join(artifacts, "pbi", "render");
  const active = join(render, "44");
  const unrelated = join(render, "other");
  mkdirSync(join(active, "before"), { recursive: true });
  mkdirSync(unrelated);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQcEgAAAEsALmrUPacAAAAAElFTkSuQmCC", "base64");
  writeFileSync(join(render, "active-issue"), "44\n");
  writeFileSync(join(active, "examples.md"), "E1: The player sees a crater.");
  writeFileSync(join(active, "before", "00-wide.png"), png);
  writeFileSync(join(unrelated, "00-wide.png"), png);
  symlinkSync(unrelated, join(active, "after"), "junction");

  assert.deepEqual(evidenceAt(artifacts, "examples.md"), { type: "text", text: "E1: The player sees a crater." });
  assert.deepEqual(evidenceAt(artifacts, "before/00-wide.png"), { type: "image", data: png.toString("base64"), mimeType: "image/png" });
  assert.throws(() => evidenceAt(artifacts, "../other/00-wide.png"), /not a render evidence path/i);
  assert.throws(() => evidenceAt(artifacts, "state.json"), /not a render evidence path/i);
  assert.throws(() => evidenceAt(artifacts, "after/00-wide.png"), /must not be a link or alias/i);
});
