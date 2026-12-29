import assert from "node:assert/strict";
import { test } from "node:test";
import { validateSpec } from "./refine-spec.mjs";

const valid = `<!-- archon:spec kind=chore -->

## Request

> Keep the queue reliable.

## Goal

Maintainers can refine issues and read failures.

## Acceptance criteria

- [ ] The workflow records the original failure.

## Out of scope

- Other queues.
`;

test("refinement validation accepts a chore spec with an acceptance checkbox", () => {
  assert.equal(validateSpec(valid), valid);
});

test("refinement validation rejects an unrefined body and implementation handoffs", () => {
  assert.throws(() => validateSpec("ordinary issue text"), /supported archon:spec marker/u);
  assert.throws(
    () => validateSpec(`${valid}\n## Implementation handoff\n\nDo this next.\n`),
    /must not contain implementation handoff or plan sections/u,
  );
});
