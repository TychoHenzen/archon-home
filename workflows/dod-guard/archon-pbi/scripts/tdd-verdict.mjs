// What the checks of the three roles' turns share: a wrong verdict, the count
// of the staged test cases, and the push of a turn's commit.
import { git, pushed } from "./build-start.mjs";
import { caseCount } from "./tdd-checks.mjs";

export const wrong = (detail) => ({ outcome: "wrong", detail });

export const stagedCases = (repo) => caseCount(git(repo, ["diff", "--cached", "-U0", "--", "UnitTests/"]));

// `verdict` with the head of the branch once it is pushed, or what `failed`
// makes of the message of a push that did not go through.
export function pushedAs(repo, branch, { verdict, failed }) {
  try {
    return { ...verdict, sha: pushed(repo, branch) };
  } catch (error) {
    return failed(error.message);
  }
}
