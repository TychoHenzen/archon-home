// A lost connection makes a scheduled run wait, or ends its tick busy, and a
// refusal by GitHub still fails it. The errors are those of the runs that
// failed on 2026-12-14 and 2026-12-15.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OFFLINE, WAIT_MS, isNetworkFailure, unlessOffline, waitOutOutage } from "./network.mjs";

const PACK = fileURLToPath(new URL("../..", import.meta.url));
const LOST = [
  "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
  "fatal: unable to access 'https://github.com/o/r.git/': Recv failure: Connection was reset",
  'Post "https://api.github.com/graphql": read tcp 10.0.0.2:1->140.82.121.5:443: wsarecv: An existing connection was forcibly closed by the remote host.',
  'Post "https://api.github.com/x": dial tcp 140.82.121.6:443: connectex: A connection attempt failed because the connected party did not properly respond',
  'Get "https://api.github.com/x": net/http: TLS handshake timeout',
  "error connecting to api.github.com",
  'Get "https://api.github.com/x": unexpected EOF',
  "Cannot detect default branch for C:\\r: git ls-remote origin timed out after 10s.",
  "API Error: Can't reach the API server - check your internet or DNS (ENOTFOUND)",
];
const REFUSED = [
  "gh: Must have admin rights to Repository. (HTTP 403)",
  "The 'projectsV2' field requires one of the following scopes: ['read:project']",
  "gh: Not Found (HTTP 404)",
  "remote: Invalid username or token. fatal: Authentication failed for 'https://github.com/o/r.git/'",
  "ENOSPC: no space left on device",
  "gh: HTTP 504",
  "bash: line 3: unexpected EOF while looking for matching `\"'",
  "connect ECONNREFUSED 127.0.0.1:3090",
  "",
];

// A clock that only the pauses move.
function outage({ tries, error = LOST[0], step = 60_000 }) {
  let clock = 0;
  let calls = 0;
  const said = [];
  const seams = { now: () => clock, pause: () => { clock += step; }, say: (line) => said.push(line) };
  const work = () => {
    calls += 1;
    if (calls <= tries) {
      throw new Error(error);
    }
    return "done";
  };
  return { work, seams, said, calls: () => calls };
}

test("a lost connection is told from a refusal", () => {
  for (const text of LOST) {
    assert.equal(isNetworkFailure(new Error(text)), true, text);
  }
  for (const text of REFUSED) {
    assert.equal(isNetworkFailure(new Error(text)), false, text);
  }
  assert.equal(isNetworkFailure(Object.assign(new Error("Command failed: gh"), { stderr: LOST[2] })), true);
});

test("work waits out an outage and then runs, saying so once each way", () => {
  const { work, seams, said } = outage({ tries: 90 });
  assert.equal(waitOutOutage(work, seams), "done");
  assert.equal(said.length, 2);
  assert.match(said[0], /waits for the connection: .*Could not resolve host/u);
  assert.equal(said[1], "the connection is back after 90 minutes");
});

test("a refusal is thrown at once, and an outage once the limit has passed", () => {
  const refused = outage({ tries: 5, error: REFUSED[0] });
  assert.throws(() => waitOutOutage(refused.work, refused.seams), /admin rights/u);
  assert.equal(refused.calls(), 1);
  const long = outage({ tries: Infinity });
  assert.throws(() => waitOutOutage(long.work, { ...long.seams, limitMs: 180_000 }), /Could not resolve host/u);
  assert.equal(long.calls(), 4);
});

test("a tick that loses its connection defers, and any other failure is thrown", () => {
  const failing = (text) => () => { throw new Error(text); };
  assert.match(unlessOffline(failing(LOST[2]), (reason) => reason), new RegExp(`^${OFFLINE}`, "u"));
  assert.throws(() => unlessOffline(failing(REFUSED[0]), () => "busy"), /admin rights/u);
  assert.equal(unlessOffline(() => "picked", () => "busy"), "picked");
});

// Archon stops a node at its timeout, five minutes unless it sets one, so a
// node that can wait needs one longer than the wait.
test("every scheduled workflow's first node outlasts the wait", () => {
  const waits = /network\.mjs" wait|dod-guard-copy\.mjs" pin/u;
  const first = [];
  for (const folder of readdirSync(PACK).filter((name) => name.startsWith("archon-") && !name.includes("."))) {
    for (const file of readdirSync(join(PACK, folder)).filter((name) => name.endsWith(".yaml"))) {
      const text = readFileSync(join(PACK, folder, file), "utf8").replaceAll("\r\n", "\n");
      const node = text.split(/\n(?= *- id: )/u).slice(1).find((part) => waits.test(part));
      if (node) {
        const timeout = Number(/^ *timeout: (\d+)$/mu.exec(node)?.[1] ?? 0);
        assert.ok(timeout > WAIT_MS, `${file}'s waiting node has timeout ${timeout}`);
        first.push(file);
      }
    }
  }
  for (const name of ["pbi-build-queue", "pbi-refine-queue", "pbi-merge-queue", "pbi-discovery-queue", "pbi-upkeep-queue", "pbi-ask", "worktree-cleanup", "daily-review", "pbi-metrics"]) {
    assert.ok(first.includes(`${name}.yaml`), `${name} never waits`);
  }
});
