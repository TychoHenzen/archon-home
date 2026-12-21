// What the turn state and the briefs both use: the roles, their tries, the
// limit on cases per example and the example the build is on.

export const ROLE_NAMES = { test: "tester", implement: "implementer", refactor: "refactorer" };

// Tries per turn, all in the role's one session, each told why the last one
// was thrown away. A tester or implementer that runs out blocks the example.
// A refactorer that runs out is skipped, since the code it started from is
// green and pushed.
export const TRIES = { test: 3, implement: 3, refactor: 2 };

// The most passing test cases one example gets. Once an example has this
// many, the build closes it as done, notes that on the issue, and moves on to
// the next example, so the root still reaches its pull request. On
// 2026-12-03 write-off #68's build spent ten cycles on one example, adding
// one edge case at a time for over seven hours, and no pull request came of
// it.
// ASSUMPTION: three cases (the simplest, a second value that forces the real
// logic, and one edge the example names) pin what one example says; a fourth
// tests something the example does not state.
export const MAX_CYCLES = 3;
export const current = (state) => state.examples.find(({ done }) => !done);

export const clip = (text, size) => {
  const flat = String(text).replace(/\s+/gu, " ").trim();
  return flat.length > size ? `${flat.slice(0, size - 3)}...` : flat;
};
