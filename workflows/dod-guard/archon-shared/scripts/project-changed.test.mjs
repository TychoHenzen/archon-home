import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changedWhileRead,
  isProjectChanged,
  PROJECT_CHANGED,
  ProjectChanged,
  unlessChanged,
} from "./project-changed.mjs";

const failure = (stderr) => Object.assign(new Error(`Command failed\n${stderr}`), { stderr });
const COUNTS =
  "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: " +
  "item list is incomplete: read 62, Project reports 63\n";

test("a snapshot that read fewer or more items than the Project reports is a Project that changed", () => {
  for (const [read, reports] of [[62, 63], [44, 42]]) {
    const line = `closure snapshot read failed: item list is incomplete: read ${read}, Project reports ${reports}`;
    const changed = changedWhileRead(failure(line));

    assert.ok(isProjectChanged(changed));
    assert.ok(changed instanceof ProjectChanged);
    assert.ok(changed.message.startsWith(PROJECT_CHANGED), changed.message);
    assert.ok(changed.message.includes(`found ${read} items and the Project reports ${reports}`));
    assert.match(changed.message, /the next tick reads the Project again$/u);
    assert.equal(changed.cause.stderr, `${line}`);
  }
});

test("every other failure of a snapshot is not a Project that changed", () => {
  const others = [
    "closure snapshot failed: closure snapshot read failed: gh: Not Found (HTTP 404)",
    "closure snapshot failed: closure snapshot read failed: gh: Resource not accessible (HTTP 403)",
    "closure snapshot failed: closure snapshot read failed: item BAD has no content",
    "",
  ];
  for (const stderr of others) {
    assert.equal(changedWhileRead(failure(stderr)), null, stderr);
  }
  assert.equal(changedWhileRead(new Error("item list is incomplete: read 1, Project reports 2")), null);
  assert.equal(changedWhileRead(undefined), null);
});

test("unlessChanged gives the reason in place of a Project that changed and rethrows anything else", () => {
  const changed = () => {
    throw changedWhileRead(failure(COUNTS));
  };
  const reasoned = unlessChanged(changed, (reason) => ({ busy: reason }));
  assert.match(reasoned.busy, /^The Project changed while it was read/u);

  assert.equal(unlessChanged(() => "read", never), "read");
  const refused = new Error("gh: Not Found (HTTP 404)");
  assert.throws(() => unlessChanged(() => { throw refused; }, never), refused);
});

function never() {
  throw new Error("the read was deferred");
}
