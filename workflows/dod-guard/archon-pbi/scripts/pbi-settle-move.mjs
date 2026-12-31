import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { runProcess } from "./discoveries.mjs";
import { moveIssue } from "./move.mjs";
import { oneLine } from "./route.mjs";

const { parkIssue } = await importDodGuard("skills", "goal-sdlc", "scripts", "park.mjs");

export function moveRoot({ repository, issue, to, reason, dir }) {
  try {
    const moved = moveIssue(runProcess, { repository, issue, to, reason, scratch: dir });
    const released = parkIssue({ action: "unpark", repository, issue });
    const problems = [...moved.problems, released.ok ? "" : `the hold stayed on #${issue}: ${released.problem}`];
    return { moved: moved.filed, problem: problems.filter(Boolean).join("; ") };
  } catch (error) {
    const failed = `The move to ${to}, where its fix belongs, failed: ${oneLine(error.message)}`;
    return { moved: "", failed, problem: oneLine(error.message) };
  }
}
