import assert from "node:assert/strict";
import { test } from "node:test";
import { inStatus } from "./backlog.mjs";
import { isPassingFailure, retryingMove } from "./retry-move.mjs";

const project = { ownerLogin: "o", number: 1, basePath: "users/o" };
const item = { fullDatabaseId: "9", project: { number: 1, owner: { login: "o" } } };
const issue = { fullDatabaseId: "5", url: "u", projectItems: { nodes: [item], pageInfo: { hasNextPage: false } } };
const fields = [{ name: "Status", node_id: "F", options: [{ id: "1", name: "Todo" }] }];
const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

// The real move, whose Status write answers each of `writes` in turn.
function move(writes) {
  const run = (command, args) => {
    if (command === process.execPath) {
      return writes.shift();
    }
    return args.includes("graphql") ? ok({ data: { repository: { issue } } }) : ok(fields);
  };
  return () => inStatus(run, { repository: "o/r", issue: 5, project, name: "Todo" });
}

const failed = (stderr, status = 1) => ({ status, stdout: "", stderr });

// What a short machine leaves of the Status write: gh's own words, a child
// that could not start, one Windows ended with no output, and Node's report
// below the first line.
const SHORT = [
  failed("project-status failed: fatal error: runtime: cannot allocate memory\n"),
  failed("project-status failed: runtime: VirtualAlloc of 8192 bytes failed with errno=1455\n"),
  { status: null, stdout: undefined, stderr: undefined, error: new Error("spawnSync node ENOMEM") },
  failed("", 3221225773),
  failed("<--- Last few GCs --->\n\nFATAL ERROR: Reached heap limit - JavaScript heap out of memory\n", 134),
];

test("a Status write that ran out of memory is tried again, however it says so", () => {
  for (const reply of SHORT) {
    const writes = [reply, ok({})];
    assert.equal(retryingMove(move(writes), { pause: () => {} }), "u", reply.stderr ?? reply.error.message);
    assert.equal(writes.length, 0);
  }
});

test("a refusal does not pass by itself", () => {
  assert.equal(isPassingFailure(new Error("gh: Resource not accessible by integration (HTTP 403)")), false);
  assert.equal(isPassingFailure(new Error("o/r has no single linked GitHub Project: exit 1")), false);
});
