// The two historical source blobs are retained verbatim from protected b75a2cb.
// Only their relative module URLs are bound to this test checkout. Their old
// pick and cache-save behavior remain intact; all other dependencies were not
// changed by the original fix.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const hashes = {
  "pick-queue": "08e00c9e62cfaddba5c22ce489e0327ea3f59d2ce8eabc65c29a8ec5c0647897",
  "pick-save": "253588a6e1950ec9002614120e35822995fe2f260b1a254f9cd2d167902d1dc8",
};
function historical(name, overrides = {}) {
  const fixture = new URL(`fixtures/archived-cache-256/${name}.source.txt`, import.meta.url);
  const source = readFileSync(fixture, "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(source).digest("hex"), hashes[name]);
  const origin = new URL(`../${name}.mjs`, import.meta.url);
  const bound = source.replace(/from "(\.[^"]+)"/gu, (_match, spec) =>
    `from "${overrides[spec] ?? new URL(spec, origin).href}"`);
  return `data:text/javascript;base64,${Buffer.from(bound).toString("base64")}`;
}
export async function legacyPicker() {
  const save = historical("pick-save");
  return (await import(historical("pick-queue", { "./pick-save.mjs": save }))).pickQueue;
}
