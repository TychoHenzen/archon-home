// The brief for one turn: what happened since the role last acted, what the
// turn asks, and why an earlier try was thrown away.

import { ROLE_NAMES, TRIES, MAX_CYCLES, current, clip } from "./tdd-shared.mjs";

const DID = {
  "test:red": "added a failing test",
  "test:covered": "declared the example covered",
  "test:frame": "found that only a rendered frame of the game can show the example",
  "test:wrong": "had a test thrown away",
  "test:blocked": "stopped the build",
  "implement:green": "made the failing test pass",
  "implement:built": "built the example for the render check, with no test",
  "implement:wrong": "had a change thrown away",
  "implement:handback": "handed the test back to the tester",
  "implement:blocked": "stopped the build",
  "refactor:kept": "refactored",
  "refactor:unchanged": "left the code as it was",
  "refactor:wrong": "had a refactor thrown away",
  "workflow:capped": "closed the example at the cycle limit",
};

// The workflow's own entries (closeCapped) are news to every role.
function newsLine({ role, id, outcome, detail, sha }) {
  const commit = sha ? ` in commit ${sha.slice(0, 8)}` : "";
  const who = ROLE_NAMES[role] ?? role;
  return `- The ${who} ${DID[`${role}:${outcome}`] ?? outcome} on ${id}${commit}: ${clip(detail, 400)}`;
}

// What the other two roles did since this role last acted, newest last.
function news(state, role) {
  const mine = state.log.findLastIndex((entry) => entry.role === role);
  const since = state.log.slice(mine + 1).slice(-8);
  if (since.length > 0) {
    return since.map(newsLine);
  }
  return [mine === -1 ? "Nothing yet: this is the build's first turn." : "Nothing: the turn below is yours again."];
}

// The tester is told how many cases the example has left, so it spends them
// on what the example says rather than on edge cases it does not.
function limitLine(example) {
  const number = example.cycles + 1;
  const last = number >= MAX_CYCLES ? ` It is the last: once it passes, the build closes ${example.id} as done.` : "";
  return ` ${example.id} gets at most ${MAX_CYCLES} passing cases, and this is case ${number} of ${MAX_CYCLES}.${last}`;
}

// The implementer is told whether the tester named words of the issue that
// let the build record a saved expected-output file again from its code.
function rerecordLine(state, example) {
  if (!example.rerecord) {
    return "";
  }
  return (
    ` The tester named these words of #${state.issue} as calling for saved expected output to change on ${example.id}: "${example.rerecord}".` +
    " When your change alters what a saved file holds, leave the file alone: the build records it again from your code and commits it with your change."
  );
}

const TASK = {
  test: (state, example) =>
    (example.cycles === 0
      ? `Add the one test case that starts ${example.id}: its simplest case, failing.`
      : `Add the one next failing test case for ${example.id}, or declare ${example.id} covered when its ${example.cycles} passing case(s) already pin everything the example says.`) +
    ` When only a rendered frame of the game can show what is left of ${example.id}, declare \`frame\` instead.` +
    ` When an existing test expects what #${state.issue} changes or removes, rewrite or remove it on this turn and say so in \`retired\`.` +
    ` When ${example.id} changes what a saved expected-output file holds, such as a generated ship a test compares with a committed file, quote in \`rerecord\` the words of #${state.issue} that call for that change.` +
    limitLine(example),
  implement: (state, example) =>
    (state.turn.frame
      ? `The tester found that only a rendered frame of the game can show what is left of ${example.id}, so no test pins it. The tester said: ${state.turn.frame} ` +
        `Build that in production code, so a player in the game sees it. After the build, the render check renders the game before and after your change, and a reviewer judges from those frames whether they show ${example.id}.`
      : `Make the tester's failing test pass with the least code. The test is in commit ${state.red.sha.slice(0, 8)} (\`git show ${state.red.sha}\`). The check saw: ${state.red.detail}`) +
    rerecordLine(state, example),
  refactor: (state) =>
    "The implementer just made a test pass. Read the code and the tests this branch has changed so far " +
    `(\`git diff origin/${state.base}...HEAD\`), find the worst smell in them, and remove that smell with one refactoring. ` +
    "You may refactor the tests too, as long as every case still expects what it expected. When no smell is worth a change, change nothing.",
};

// The brief for the turn nextTurn names: what happened since the role last
// acted, what this turn asks, and why an earlier try was thrown away.
export function briefFor(state, { file, head }) {
  const example = current(state);
  const { role, tries } = state.turn;
  const lines = [
    `# Your turn as the ${ROLE_NAMES[role]}`,
    "",
    `Issue #${state.issue} in ${state.repository}, branch \`${state.branch}\`, checked out at ${head.slice(0, 8)}.`,
    `The example is ${example.id} (${example.name}); its text is in \`${file}\`. ${example.cycles} of its test cases pass so far.`,
    "",
    "## Since your last turn",
    "",
    ...news(state, role),
    "",
    "## This turn",
    "",
    TASK[role](state, example),
  ];
  if (tries.length > 0) {
    lines.push(
      "",
      `The workflow threw away your last try and reset the checkout to ${head.slice(0, 8)}, because ${tries.at(-1)}`,
      "",
      `This is try ${tries.length + 1} of ${TRIES[role]}.`,
    );
  }
  lines.push("", "The other sessions may have changed files since your last turn, so read a file again before you edit it.");
  return `${lines.join("\n")}\n`;
}
