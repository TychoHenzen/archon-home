// #163: what the refine, submit and implement commands tell a session about a
// result that only the merged code can show. A session follows these texts,
// so each test reads the text a session reads, with its line breaks folded.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as text from "./testing/prompt-text.mjs";

const { folded, mentions, read, section } = text;
const CALL = 'result-follow-up-file.mjs" %s --repository=$INPUTS.repository --issue=$INPUTS.issue --spec=';
// A guidance file is not a command, so Archon fills in no $INPUTS there. It
// writes the two as placeholders, and the command says what each stands for.
const GUIDED = CALL.replace("$INPUTS.repository", "<repository>").replace("$INPUTS.issue", "<issue>");

test("E3: the refine command says the build runs each Measured line's command and the merge check refuses", () => {
  const refine = folded(text.REFINE);
  assert.doesNotMatch(refine, /No later step checks/u);
  mentions(refine, [
    "The build runs each `Measured:` line's command at the pull request's newest commit, and the merge check",
    "refuses a pull request with any unticked line.",
    "No step compares a `Keeps:` or `Measured:` line's words with the owner's request",
  ]);
});

test("E1: refinement files a result only the merged code can show as a follow-up, and writes no line for it", () => {
  mentions(section(text.REFINE, text.REFINE_SECTION), [
    '"Done when the next daily review over an evening with several working runs shows no pick timeouts"',
    "must never become an acceptance line",
    GUIDED.replace("%s", "file"),
    "Write the spec with no example and no acceptance line for that result",
    "put the printed `outOfScope` line, as printed, in `## Out of scope`.",
    "on the Project in Backlog as an issue that changes no code and that no queue refines or builds",
    "When the body already holds a `Measured:` line for such a result, run the same command with `move`",
  ]);
  mentions(folded(text.REFINE), [
    "Replace `<repository>` with `$INPUTS.repository`, `<issue>` with `$INPUTS.issue`",
  ]);
});

test("E2: the submit command moves such a line to a follow-up without asking, off both checklists", () => {
  mentions(section(text.SUBMIT, text.SUBMIT_SECTION), [
    "move it to a follow-up issue, word for word, and do not ask the owner.",
    CALL.replace("%s", "move"),
    "takes the line off the issue's checklist, adds the follow-up to the issue's `## Out of scope`",
    "posts a comment on the issue that names the follow-up",
    "When the pull request already exists, add `--pull=<its number>`, so that the line leaves its checklist too.",
    "Run this before you write the pull request body.",
    "They must list the same criteria.",
  ]);
  mentions(folded(text.SUBMIT), ["instead of leaving it unchecked"]);
});

test("E2: the build leaves such a line for the submit step, and is not blocked by it", () => {
  mentions(folded(text.IMPLEMENT), [
    "no command at your commit prints it. Leave that line alone and name it in `summary`",
    "so that line alone never makes you report `blocked`",
  ]);
});

test("both submit nodes of pbi-step hand the repository to the command that names it", () => {
  const nodes = read("archon-pbi-step/pbi-step.yaml").split("\n  - id: ");
  const submits = nodes.filter((node) => /\n    command: submit\n/u.test(node));
  assert.equal(submits.length, 2, "the submit node after each kind of build");
  for (const node of submits) {
    assert.match(node, /\n      repository: "\$INPUTS\.repository"\n/u, `${node.split("\n")[0]} passes no repository`);
  }
});
