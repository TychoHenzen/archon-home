import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { closure } from "./closure-run.mjs";

// dod-guard's closure.mjs as these tests need it. Given --say=<line>, it
// fails the way closure.mjs fails: that one line on stderr, and exit 1.
// Otherwise it prints an empty plan.
const FAKE = [
  'const said = process.argv.find((arg) => arg.startsWith("--say="));',
  "if (said) {",
  "  process.stderr.write(`${said.slice(6)}\\n`);",
  "  process.exitCode = 1;",
  "} else {",
  "  process.stdout.write('{\"closes\":[]}\\n');",
  "}",
].join(" ");
const say = (line) => `--say=${line}`;

// Runs the fake in place of closure.mjs through the real execFileSync, with
// the options closure() passes. A closure() that stopped piping stderr would
// leave the thrown error without closure's line.
const fake = (file, [, ...args], options) =>
  execFileSync(file, ["-e", FAKE, "--", ...args], options);

test(
  "a Project snapshot that GitHub's server failed with 504 on every try " +
    "says so and names the read",
  () => {
    const line = "closure snapshot failed: closure snapshot read failed: " +
      "graphql repository.projectsV2: gh: HTTP 504";
    const args = ["snapshot", "--repository=o/r", "--output=s.json"];
    const said = "GitHub's server failed with HTTP 504 while the closure " +
      "snapshot read the Project";

    assert.throws(() => closure([...args, say(line)], fake), ({ message }) => {
      assert.ok(message.startsWith(said), message);
      assert.ok(message.includes(`(${line})`), message);
      return true;
    });
  },
);

// The four failures that pass on their own besides a 502, 503 or 504, as
// closure.mjs's one line quotes them once the snapshot's retries are spent.
const PASSING = [
  'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
  'Post "https://api.github.com/graphql": unexpected EOF',
  "gh api graphql: error connecting to api.github.com",
  "gh: Something went wrong while executing your query. Please try again.",
];
const READ = "closure snapshot failed: closure snapshot read failed: " +
  "graphql repository.projectsV2: ";

test(
  "a Project snapshot that gave up on a network failure says GitHub could " +
    "not be reached, quotes the line and says the next run can try again",
  () => {
    const args = ["snapshot", "--repository=o/r", "--output=s.json"];
    const opening = "GitHub could not be reached while the closure snapshot " +
      "read the Project";

    for (const failure of PASSING) {
      const line = `${READ}${failure}`;

      assert.throws(() => closure([...args, say(line)], fake), (error) => {
        assert.ok(error.message.startsWith(opening), error.message);
        assert.ok(error.message.includes(`(${line})`), error.message);
        assert.match(error.message, /the next run can try again$/u);
        assert.doesNotMatch(error.message, /Command failed|token/u);
        assert.equal(error.cause.status, 1);
        return true;
      });
    }
  },
);

test(
  "a Project snapshot that failed with a network failure it does not retry " +
    "throws closure's own failure as it was",
  () => {
    const line = `${READ}dial tcp: lookup api.github.com: no such host`;
    const args = ["snapshot", "--repository=o/r", "--output=s.json"];

    assert.throws(() => closure([...args, say(line)], fake), (error) => {
      assert.match(error.message, /^Command failed: /u);
      assert.ok(error.message.endsWith(`\n${line}\n`), error.message);
      return true;
    });
  },
);

test(
  "a Project snapshot that failed for any other reason throws closure's " +
    "own failure as it was",
  () => {
    const line = "closure snapshot failed: closure snapshot read failed: " +
      "repos/o/r/issues/5: gh: Server Error (HTTP 500)";
    const args = ["snapshot", "--repository=o/r", "--output=s.json"];

    assert.throws(() => closure([...args, say(line)], fake), (error) => {
      assert.match(error.message, /^Command failed: /u);
      assert.ok(error.message.endsWith(`\n${line}\n`), error.message);
      assert.equal(error.status, 1);
      return true;
    });
  },
);

test("a closure command that writes keeps its own failure, 502 or not", () => {
  const line = "closure apply failed: closing #5: gh: Server Error (HTTP 502)";
  const args = ["apply", "--snapshot=s.json", say(line)];

  assert.throws(() => closure(args, fake), /^Error: Command failed: /u);
});

test(
  "a closure command that reads the saved snapshot or writes keeps its own " +
    "failure and runs once, even when it quotes a passing failure",
  () => {
    const commands = [
      ["plan", "--snapshot=s.json"],
      ["annotate", "--snapshot=s.json", "--output=a.json"],
      ["apply", "--snapshot=s.json"],
    ];

    for (const command of commands) {
      for (const failure of PASSING) {
        const line = `closure ${command[0]} failed: ${failure}`;
        let runs = 0;
        const once = (...call) => {
          runs += 1;
          return fake(...call);
        };

        assert.throws(() => closure([...command, say(line)], once), (error) => {
          assert.match(error.message, /^Command failed: /u);
          assert.ok(error.message.endsWith(`\n${line}\n`), error.message);
          return true;
        });
        assert.equal(runs, 1, `${command[0]} ran ${runs} times`);
      }
    }
  },
);

test("a closure command that succeeds returns its stdout", () => {
  const plan = closure(["plan", "--snapshot=s.json"], fake);
  assert.equal(plan, '{"closes":[]}\n');
});
