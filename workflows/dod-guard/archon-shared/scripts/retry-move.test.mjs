import assert from "node:assert/strict";
import { test } from "node:test";
import { inStatus, linkedProject } from "./backlog.mjs";
import { isPassingFailure, retryingMove } from "./retry-move.mjs";

const project = { ownerLogin: "o", number: 1, basePath: "users/o" };
const item = { fullDatabaseId: "9", project: { number: 1, owner: { login: "o" } } };
const issue = { fullDatabaseId: "5", url: "u", projectItems: { nodes: [item], pageInfo: { hasNextPage: false } } };
const fields = [{ name: "Status", node_id: "F", options: [{ id: "1", name: "Todo" }] }];
const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

const read = (args) => ok(args.includes("graphql") ? { data: { repository: { issue } } } : fields);

// The real move, whose Status write answers each of `writes` in turn.
function move(writes) {
  const run = (command, args) => (command === process.execPath ? writes.shift() : read(args));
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

// Node prints its report under its first line, and linked-project.mjs and gh pass it on whole.
const NODE_REPORT = "\n<--- Last few GCs --->\n\nFATAL ERROR: Reached heap limit - JavaScript heap out of memory\n";
const GO_REPORT = "runtime: VirtualAlloc of 8192 bytes failed with errno=8\nfatal error: out of memory\n";

test("a shortage below the first line is tried again at each step of the move, and named", () => {
  const bare = { ...issue, projectItems: { nodes: [], pageInfo: { hasNextPage: false } } };
  const withoutItem = (args) => (args.includes("graphql") ? ok({ data: { repository: { issue: bare } } }) : read(args));
  const added = (args) => (args.includes("POST") ? ok({ id: 9 }) : withoutItem(args));
  const steps = [
    ["the project lookup", (command) => command === process.execPath, added],
    ["the item read", (_command, args) => args.includes("graphql"), added],
    ["the field read", (_command, args) => String(args[1]).includes("/fields"), added],
    ["the add", (_command, args) => args.includes("POST"), added],
  ];
  for (const [step, hits, answer] of steps) {
    for (const report of [`linked-project failed: gh failed: ${NODE_REPORT}`, GO_REPORT]) {
      let shortages = 1;
      const run = (command, args) => {
        if (shortages > 0 && hits(command, args)) {
          shortages -= 1;
          return failed(report);
        }
        const script = String(args[0]);
        if (command !== process.execPath) return answer(args);
        return ok(script.includes("linked-project") ? { project } : {});
      };
      const moved = () => {
        const target = { repository: "o/r", issue: 5, name: "Todo" };
        return inStatus(run, { ...target, project: linkedProject(run, "o/r", { pauses: [] }) });
      };
      const named = /out of memory(?:\); the shortage passes on its own.*)?$/u;
      assert.throws(moved, (error) => isPassingFailure(error) && named.test(error.message), step);
      shortages = 1;
      assert.equal(retryingMove(moved, { pause: () => {} }), "u", step);
      assert.equal(shortages, 0, step);
    }
  }
});

test("a shortage in the project lookup does not blame the Project link", () => {
  for (const reply of [failed(`linked-project failed: gh failed: ${NODE_REPORT}`), failed("", 3221225773)]) {
    assert.throws(
      () => linkedProject(() => reply, "o/r", { pauses: [] }),
      (error) => !error.message.includes("no single linked") && isPassingFailure(error),
    );
  }
  const unlinked = () => linkedProject(() => failed("o/r has 0 links\n"), "o/r");
  assert.throws(unlinked, /no single linked GitHub Project: o\/r/u);
});

test("a refusal does not pass by itself", () => {
  assert.equal(isPassingFailure(new Error("gh: Resource not accessible by integration (HTTP 403)")), false);
  assert.equal(isPassingFailure(new Error("o/r has no single linked GitHub Project: exit 1")), false);
});
