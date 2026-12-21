import assert from "node:assert/strict";
import { test } from "node:test";
import * as fixture from "./testing/project-lookup.mjs";

const { LINKED, PAUSES, PROJECT, failedWith, lookup } = fixture;

const NO_MEMORY = "fatal error: runtime: cannot allocate memory";

test(
  "E2: a Project lookup that gh's memory shortage failed once goes on with " +
    "the Project the retry read",
  () => {
    const { calls, waits, find } = lookup(failedWith(NO_MEMORY), LINKED);

    assert.deepEqual(find(), PROJECT);
    assert.equal(calls.length, 2);
    assert.deepEqual(waits, [PAUSES[0]]);
  },
);

test(
  "E3: a Project lookup that fails on a memory shortage on every try quotes " +
    "the shortage, not an unreachable GitHub or the Project link",
  () => {
    const reply = failedWith(NO_MEMORY);
    const { calls, waits, find } = lookup(reply, reply, reply);

    assert.throws(find, ({ message }) => {
      assert.ok(message.includes(NO_MEMORY), message);
      assert.match(message, /linked GitHub Project, on the first try/u);
      assert.doesNotMatch(message, /could not be reached|has no single linked/u);
      return true;
    });
    assert.equal(calls.length, PAUSES.length + 1);
    assert.deepEqual(waits, PAUSES);
  },
);
