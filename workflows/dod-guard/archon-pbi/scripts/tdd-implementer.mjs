// Judges the implementer's turn and, when it passes, commits and pushes the
// change.
import { git, someOf } from "./build-start.mjs";
import { changedPaths } from "./checkout.mjs";
import { insideTests } from "./tdd-checks.mjs";
import { afterGates } from "./tdd-record-again.mjs";
import { pushedAs, wrong } from "./tdd-verdict.mjs";

// Why the turn broke the implementer's rules, or null when it did not.
function brokenRule(repo, tests) {
  const changed = changedPaths(repo);
  if (changed.length === 0) {
    return wrong("the implementer changed nothing.");
  }
  const touched = insideTests(changed, tests);
  if (touched.length === 0) {
    return null;
  }
  return wrong(
    `the implementer changed the tests, which only the tester may do: ${someOf(touched)}. ` +
      "When the issue makes an existing test wrong, hand the case back and name that test, " +
      "and the tester rewrites or removes it. " +
      "Leave a saved expected-output file alone too: when the issue calls for what it holds to change, " +
      "the build records it again from your code.",
  );
}

// The commit's body and the verdict's detail, naming the files recorded again.
function withRecord(record, { body, detail }) {
  if (!record.note) {
    return { body, detail };
  }
  const recorded = record.recorded.join(", ");
  return { body: `${record.note}\n\n${body}`, detail: `${detail}, with ${recorded} recorded again from the new code` };
}

// The implementer's turn: the tests and the saved files untouched, every gate
// green, with the saved files recorded again from the new code where the
// issue calls for that. Then the change is committed with `message`
// ([subject, body]) and pushed, and the turn ends in `verdict`. A commit that
// carries recorded files opens its body with their names and the issue's
// words that call for the change.
function implemented(args, message, verdict) {
  const { repo, profile, state } = args;
  const broken = brokenRule(repo, profile.tests);
  if (broken) {
    return broken;
  }
  const record = afterGates(args);
  if (record.failed) {
    return wrong(record.failed);
  }
  const { body, detail } = withRecord(record, { body: message[1], detail: verdict.detail });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message[0], "-m", body]);
  // ASSUMPTION: a run that dies between this push and the state write leaves
  // origin ahead of the turn's base; the next start reads the trailer back
  // from origin and goes on from there.
  return pushedAs(repo, state.branch, {
    verdict: { ...verdict, detail },
    failed: (error) => ({
      outcome: "blocked",
      detail: `the workflow could not push the ${verdict.outcome} commit: ${error}`,
    }),
  });
}

// A green commit carries `Cycle: <id>`, so a later run counts the example's passing cases.
export function greenCheck(args) {
  const { state, turn } = args;
  const example = state.examples.find(({ id }) => id === turn.id);
  const subject = `Pass ${turn.id} case ${example.cycles + 1}: ${turn.name} (#${state.issue})`;
  const verdict = { outcome: "green", detail: "the case passes with every gate green" };
  return implemented(args, [subject, `Cycle: ${turn.id}`], verdict);
}

// A frame turn's commit carries `Example: <id>`, which closes the example as
// a covered example's commit does. No test pins what it built, so its
// evidence is the render check's frames, and submit reads the subject to
// tell the two apart.
export function builtCheck(args) {
  const { state, turn } = args;
  const subject = `Build ${turn.id} for the render check: ${turn.name} (#${state.issue})`;
  const evidence = `No test can show ${turn.id}, so the render check's frames of the game are its evidence.`;
  const body = `${evidence}\n\nExample: ${turn.id}`;
  const detail = `${turn.id} is built with every gate green, for the render check to show`;
  return implemented(args, [subject, body], { outcome: "built", detail });
}
