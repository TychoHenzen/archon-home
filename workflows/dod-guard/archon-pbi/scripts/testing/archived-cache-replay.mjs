import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evidenceOf } from "../change-watch.mjs";
import { pickFrom } from "../pick-read.mjs";
import { probeReply, changedIssue } from "./archived-cache-wire.mjs";
const budget = () => ({
  core: { remaining: 4000, limit: 5000, reset: 0 },
  graphql: { remaining: 5000, limit: 5000, reset: 0 },
});
const decide = (read) => pickFrom("merge", { ...read, held: new Map(), preview: true });
function archivedPull({ snapshot, watch, verdicts }, branch) {
  const [pr] = snapshot.pullRequests;
  assert.equal(branch, pr.head.ref);
  assert.equal(verdicts[0][1].reviewed, false);
  return [{
    number: pr.number, isCrossRepository: watch.pulls[0].cross,
    reviews: { nodes: [], pageInfo: { hasNextPage: false } },
  }];
}
function seams({ fixed, store, raw }, wholeRead) {
  return {
    store, now: () => Date.parse(fixed.at), gh: () => JSON.stringify({ data: { repository: raw } }),
    details: (_repo, numbers) => {
      assert.deepEqual(numbers, [256]);
      return new Map([[256, changedIssue(fixed)]]);
    },
    annotate: (snapshot) => ({ read: snapshot, pending: 0 }),
    take: wholeRead, readPulls: (branch) => archivedPull(fixed, branch), limits: budget,
  };
}
export function replay(picker, { old, fixed }, dir) {
  const raw = probeReply(fixed);
  assert.deepEqual(evidenceOf(raw), { fingerprint: fixed.fingerprint, watch: fixed.watch });
  const store = join(dir, "store");
  mkdirSync(store, { recursive: true });
  const cache = join(store, "tychohenzen__write-off.json");
  writeFileSync(cache, JSON.stringify(old));
  let whole = 0;
  const take = () => {
    whole += 1;
    return { read: structuredClone(fixed.snapshot), pending: 0 };
  };
  const options = { queue: "merge", repository: old.repository, dir, apply: false, flow: "spec", decide };
  const picked = picker(options, seams({ fixed, store, raw }, take));
  const entry = JSON.parse(readFileSync(cache, "utf8"));
  return { picked, whole, verdict: new Map(entry.verdicts).get(256) ?? null };
}
