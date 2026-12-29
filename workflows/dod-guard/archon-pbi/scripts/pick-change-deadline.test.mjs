import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "../../archon-shared/scripts/testing.mjs";
import { PICK_MS } from "./deadline.mjs";
import { readChange } from "./change-read.mjs";
import { pickCommand } from "./pbi-pick.mjs";
import { pickRead } from "./pick-read.mjs";
import { github } from "./testing/idle-github.mjs";
import { REPO } from "./testing/idle-rows.mjs";

function setup(t) {
  const dir = scratch(t, "merge-pick-deadline-");
  const store = scratch(t, "merge-pick-store-");
  const hub = github([{ number: 42, status: "In Progress", state: "open", pull: true }]);
  const pick = (deadline, overrides = {}) => pickRead(
    { queue: "merge", repository: REPO, dir, deadline },
    { ...hub.seams, held: () => new Map(), store, ...overrides },
  );
  return { dir, hub, pick };
}

function stalled(_command, _args, options) {
  assert.ok(options.timeout > 0 && options.timeout <= 500, "subprocess uses the remaining budget");
  return spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], options);
}

test("a merge pick stops a stalled GitHub change check and its next healthy tick takes the same issue", (t) => {
  const { dir, hub, pick } = setup(t);
  const old = Date.now();
  const late = pick(old + 500, { gh: undefined, probeSpawn: stalled });

  assert.deepEqual([late.state, late.issue], ["busy", null]);
  assert.match(late.reason, /8-minute limit .*while waiting for the GitHub change check/u);
  assert.ok(Date.now() - old < 5000, "the sleeping child is stopped promptly");
  assert.deepEqual(hub.calls, ["api rate_limit"], "no snapshot, closure, or second budget read");
  assert.equal(existsSync(join(dir, "annotated.json")), false);

  const next = pick(Date.now() + PICK_MS);
  assert.deepEqual([next.state, next.issue], ["picked", 42]);
});

test("a stalled GitHub rate-limit check cannot stop the pick from reporting busy", (t) => {
  const { hub, pick } = setup(t);
  const late = pick(Date.now() + 500, { limits: undefined, budgetSpawn: stalled });
  assert.deepEqual([late.state, late.issue], ["busy", null]);
  assert.match(late.reason, /while waiting for the GitHub rate-limit check/u);
  assert.deepEqual(hub.calls, []);
});

test("a real GitHub refusal stays a failure even if its follow-up budget read times out", (t) => {
  const { pick } = setup(t);
  const refusal = new Error("gh: token is missing read:project (HTTP 403)");
  const budget = { core: { remaining: 4000 } };
  let reads = 0;
  assert.throws(() => pick(Date.now() + 500, {
    take: () => { throw refusal; },
    limits: (options) => {
      if (++reads === 1) return budget;
      stalled(null, null, options);
      throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
    },
  }), (error) => error === refusal);
});

test("the GitHub change check cannot start a retry after the same deadline", (t) => {
  const { pick } = setup(t);
  let attempts = 0;
  const late = pick(Date.now() + 200, {
    gh: undefined,
    probeSpawn: () => {
      attempts += 1;
      return { status: 1, stderr: "gh: upstream failure (HTTP 502)", stdout: "" };
    },
  });
  assert.deepEqual([late.state, late.issue], ["busy", null]);
  assert.match(late.reason, /while waiting for the GitHub change check/u);
  assert.equal(attempts, 1);
});

test("a GitHub change check retry receives only the time left before its deadline", () => {
  const timeouts = [];
  const response = readChange(["api", "repos/TychoHenzen/archon-home"], {
    deadline: Date.now() + 5000,
    spawn: (_command, _args, options) => {
      timeouts.push(options.timeout);
      return timeouts.length === 1
        ? { status: 1, stderr: "gh: upstream failure (HTTP 502)", stdout: "" }
        : { status: 0, stderr: "", stdout: "[]" };
    },
  });

  assert.equal(response, "[]");
  assert.equal(timeouts.length, 2);
  assert.ok(timeouts[0] > timeouts[1], "the retry gets a smaller remaining timeout");
  assert.ok(timeouts[1] > 0, "the retry starts before the deadline");
});

test("the queue's pick command persists a busy result instead of a chosen merge root", (t) => {
  const { dir, pick } = setup(t);
  const options = { queue: "merge", workflow: "pbi-merge-queue", repository: REPO, dir, "pick-only": "true" };
  const output = pickCommand(options, {
    memory: () => null,
    choose: ({ deadline }) => pick(deadline, {
      gh: undefined,
      probeSpawn: () => ({ status: null, error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) }),
    }),
  });
  const result = JSON.parse(output);
  const persisted = JSON.parse(readFileSync(join(dir, "pick.json"), "utf8"));
  assert.deepEqual([result.state, result.issue, persisted.state, persisted.issue], ["busy", null, "busy", null]);
  assert.match(result.reason, /while waiting for the GitHub change check/u);
});
