import assert from "node:assert/strict";
import { test } from "node:test";
import { alertOf } from "./alerts.mjs";
import { issueTextOf } from "./texts.mjs";
import { raw } from "./testing/github.mjs";

test("a new issue's text keeps add-backlog-idea's layout and names an alert with no patched version", () => {
  const unpatched = raw(3, { security_vulnerability: { ...raw(3).security_vulnerability, first_patched_version: null } });
  const text = issueTextOf({ key: "npm/lodash/package-lock.json", alerts: [raw(1), unpatched].map(alertOf) }, "run-1");
  assert.equal(text.problem, "");
  assert.equal(text.title, "Upgrade lodash in package-lock.json: 2 Dependabot alerts, high");
  assert.match(text.body, /No patched version exists yet for alert #3\./u);
});
