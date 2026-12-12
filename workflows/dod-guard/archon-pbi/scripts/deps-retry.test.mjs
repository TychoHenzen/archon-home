// What deps.mjs does when the network drops during the install: it waits and
// runs npm again for the network errors npm names, once per pause, and stops
// at once on any other failure. A stand-in for npm says what each try prints,
// and a recording pause stands in for the wait. One test runs the real npm
// against a registry address that refuses every connection, so no test
// reaches a registry.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../../archon-shared/scripts/testing.mjs";
import { installDependencies, RETRY_PAUSES_MS } from "./deps.mjs";
import { fakeNpm, IGNORED, NPM, repoWith } from "./testing/deps-repo.mjs";

const OFFLINE = [
  "npm error code ENOTFOUND",
  "npm error network request to https://registry.npmjs.org/acorn failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
].join("\n");
const OUT_OF_SYNC =
  "npm error code EUSAGE\nnpm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.";

// An npm whose tries print `outputs` in turn and fail, then install as the
// fake one does. Each call goes to `calls`.
function npmThatFailsWith(calls, outputs) {
  const installs = fakeNpm(calls);
  return (repo, args) => {
    const output = outputs[calls.length];
    if (output === undefined) return installs(repo, args);
    calls.push(args);
    return { status: 1, error: "", output };
  };
}

function setUp(t) {
  const repo = repoWith(t, { ...NPM, ...IGNORED });
  const waits = [];
  return { repo, waits, pause: (milliseconds) => waits.push(milliseconds) };
}

test("the pauses wait out an outage of about seven minutes", () => {
  assert.deepEqual(RETRY_PAUSES_MS, [30000, 60000, 120000, 240000]);
});

test("an install that loses the network is run again and then succeeds", (t) => {
  const { repo, waits, pause } = setUp(t);
  const calls = [];
  const run = npmThatFailsWith(calls, [OFFLINE, OFFLINE]);
  const result = installDependencies({ repo, run, pause });
  assert.equal(result.state, "installed");
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [30000, 60000]);
  assert.equal(git(repo, ["status", "--porcelain", "-uall"]), "");
});

test("a network that stays down fails after the last pause", (t) => {
  const { repo, waits, pause } = setUp(t);
  const calls = [];
  const down = RETRY_PAUSES_MS.map(() => OFFLINE).concat(OFFLINE);
  const run = npmThatFailsWith(calls, down);
  const failure = /npm ci failed \(exit code 1\) after 5 tries/u;
  assert.throws(() => installDependencies({ repo, run, pause }), failure);
  assert.equal(calls.length, 5);
  assert.deepEqual(waits, RETRY_PAUSES_MS);
});

test("a failure that is not the network stops at once, with no wait", (t) => {
  const { repo, waits, pause } = setUp(t);
  const calls = [];
  const run = npmThatFailsWith(calls, [OUT_OF_SYNC]);
  const failure = /^Error: npm ci failed \(exit code 1\); its output is above$/u;
  assert.throws(() => installDependencies({ repo, run, pause }), failure);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("each network error npm names is waited out", (t) => {
  const named = [
    "npm error code ECONNRESET",
    "npm error errno ETIMEDOUT",
    "getaddrinfo EAI_AGAIN registry.npmjs.org",
    "connect ECONNREFUSED 127.0.0.1:443",
    "npm error network This is a problem related to network connectivity.",
    "npm ERR! network This is a problem related to network connectivity.",
  ];
  for (const output of named) {
    const { repo, waits, pause } = setUp(t);
    const run = npmThatFailsWith([], [output]);
    assert.equal(installDependencies({ repo, run, pause }).state, "installed");
    assert.deepEqual(waits, [30000], output);
  }
});

test("a network word inside another message is not an outage", (t) => {
  const { repo, waits, pause } = setUp(t);
  const said = "npm error notarget No matching version found for networkx";
  const run = npmThatFailsWith([], [said]);
  assert.throws(() => installDependencies({ repo, run, pause }), /npm ci failed/u);
  assert.deepEqual(waits, []);
});

// Sets an environment variable for one test.
function setEnv(t, name, value) {
  const saved = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  });
}

test("the real npm's refused connection is read and waited out", (t) => {
  setEnv(t, "npm_config_registry", "http://127.0.0.1:1/");
  setEnv(t, "npm_config_fetch_retries", "0");
  const needs = { name: "app", version: "1.0.0", private: true };
  needs.dependencies = { "no-such-package": "1.0.0" };
  const repo = repoWith(t, {
    ...IGNORED,
    "package.json": JSON.stringify(needs),
  });
  const waits = [];
  const pause = (milliseconds) => waits.push(milliseconds);
  const failure = /npm install failed \(exit code 1\) after 2 tries/u;
  assert.throws(
    () => installDependencies({ repo, pauses: [7], pause }),
    failure,
  );
  assert.deepEqual(waits, [7]);
});

// The lines of the deps node in pbi-task.yaml, up to the next node.
function deps() {
  const path = fileURLToPath(
    new URL("../../archon-pbi-task/pbi-task.yaml", import.meta.url),
  );
  const lines = readFileSync(path, "utf8").replaceAll("\r\n", "\n").split("\n");
  const start = lines.findIndex((line) => line.trim() === "- id: deps");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}- id: /u.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

test("the deps node's timeout outlasts every pause and five tries", () => {
  const timeout = Number(/^ {4}timeout: (\d+)$/mu.exec(deps())?.[1]);
  const waiting = RETRY_PAUSES_MS.reduce((sum, each) => sum + each, 0);
  const tries = RETRY_PAUSES_MS.length + 1;
  const eachTryMs = 60000;
  assert.ok(timeout >= waiting + tries * eachTryMs, `timeout ${timeout}`);
});
