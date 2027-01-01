// Historical #254 quiet hold, #250 build owner, and unrelated park controls.
import { heldPark, stuckPark, waitPark, waitingPark } from "./parks.mjs";
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { project, REPO } from "./testing/fake-project.mjs";

const { renderParkedRecord } = await importDodGuard("lib", "parked-record.mjs");
export const park = (id, fields) => ({ id, body: renderParkedRecord(fields), author_association: "OWNER" });
export const active = (workflow, issue, extra = {}) => ({
  id: workflow, status: "running", workflow_name: workflow, metadata: { inputs: { issue: String(issue) } }, ...extra,
});
// The real write-off #254 automatic hold and paired full advice, 2026-12-31.
export const reason = [
  "Step root__apply-spec of the refine queue's run failed on #254:",
  "Bash node 'root__apply-spec' failed [exit 2] running 'C:\\Program Files\\Git\\bin\\bash.exe':",
  "refine-spec.mjs: refined body needs ## Request. The run had finished 1 steps,",
  "and the issue still waits for the refinement stage (#254 waits only for #253,",
  "which the build queue can take next, so it is refined now, one step ahead of the build).",
].join(" ");
export const parkId = 8239729655;
export const adviceId = 8239730186;
export function fixture() {
  const snapshot = project(
    [250, "In Progress"], [253, "Todo"], [254, "Backlog"], [96, "Backlog"],
    [97, "Backlog"], [98, "Backlog"], [99, "Backlog"],
  );
  const by = (number) => snapshot.issues.find((issue) => issue.number === number);
  by(254).blockedBy = [{ repository: REPO, number: 253, state: "open" }];
  const advice = "## Why the workflow held this issue\n\n<!-- pbi-hold advice -->\n\n"
    + "The hold comment quotes only the start of this. The next run that tries this issue reads all of it.\n\n"
    + `${reason}\n`;
  by(254).comments = [park(parkId, heldPark(reason)), { id: adviceId, author_association: "OWNER", body: advice }];
  by(250).comments = [park(250, heldPark("it is actively being fixed"))];
  by(96).comments = [park(96, stuckPark("owner must play milestone 5 and say go"))];
  by(97).comments = [park(97, waitPark("#253", "real prerequisite"))];
  by(98).comments = [park(98, waitingPark("owner must answer"))];
  by(99).comments = [park(99, heldPark("active refinement"))];
  return snapshot;
}
export const owner = active("pbi-build-work", 250);
export const refiner = active("pbi-refine-work", 99);
export const dispatch = active("pbi-dispatch", 0, { id: "dispatch", active_nodes: ["plan"] });
