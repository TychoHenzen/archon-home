import assert from "node:assert/strict";
import { test } from "node:test";
import { closure } from "./closure-run.mjs";
import { fake, say } from "./testing/closure-fake.mjs";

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
const SNAPSHOT = ["snapshot", "--repository=o/r", "--output=s.json"];

test(
  "a Project snapshot that gave up on a network failure says GitHub could " +
    "not be reached, quotes the line and says the next run can try again",
  () => {
    const opening = "GitHub could not be reached while the closure snapshot " +
      "read the Project";

    for (const failure of PASSING) {
      const line = `${READ}${failure}`;

      assert.throws(() => closure([...SNAPSHOT, say(line)], fake), (error) => {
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

    assert.throws(() => closure([...SNAPSHOT, say(line)], fake), (error) => {
      assert.match(error.message, /^Command failed: /u);
      assert.ok(error.message.endsWith(`\n${line}\n`), error.message);
      return true;
    });
  },
);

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
