// The command line of slices-file.mjs, which refine-spec starts to split a
// composite issue (commands/refine-spec.md, "Split a composite issue"):
//
//   node slices.mjs lines  --repository=o/r --issue=129
//   node slices.mjs check  --repository=o/r --issue=129 --plan=<file>
//   node slices.mjs file   --repository=o/r --issue=129 --plan=<file>
//   node slices.mjs finish --repository=o/r --issue=129
//   node slices.mjs clear  --repository=o/r --issue=129
//
// `lines` prints the issue's body with the line numbers the plan uses.
// `check` names every fault of a plan and writes nothing. `clear` closes what a
// split that never finished left, for an issue that is closed instead. The plan's `file`
// paths are read from the folder the plan is in.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { countOption, runCli } from "../../archon-shared/scripts/cli.mjs";
import { runProcess } from "./discoveries.mjs";
import { checkSlices } from "./slices-check.mjs";
import { clearLeftovers, fileSlices, finishSlices } from "./slices-file.mjs";
import { readOne } from "./slices-github.mjs";
import { numberedText } from "./slices-lines.mjs";

const atOf = (args) => ({ repository: args.repository, issue: countOption(args.issue, "issue") });

export function readPlan(file) {
  const plan = JSON.parse(readFileSync(file, "utf8"));
  const bodyOf = (slice) => readFileSync(resolve(dirname(file), String(slice.file)), "utf8");
  return { ...plan, slices: (plan.slices ?? []).map((slice) => ({ ...slice, body: bodyOf(slice) })) };
}

function withScratch(act) {
  const scratch = mkdtempSync(join(tmpdir(), "pbi-slices-"));
  try {
    return JSON.stringify(act(scratch));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function planned(act) {
  return (args) => {
    if (!args.plan) {
      throw new Error("missing --plan");
    }
    return withScratch((scratch) => act(runProcess, { ...atOf(args), plan: readPlan(args.plan), scratch }));
  };
}

runCli({
  url: import.meta.url,
  name: "slices.mjs",
  required: ["repository", "issue"],
  commands: {
    clear: (args) => JSON.stringify({ closed: clearLeftovers(runProcess, atOf(args)) }),
    lines: (args) => numberedText(readOne(runProcess, atOf(args)).body),
    check: planned(checkSlices),
    file: planned(fileSlices),
    finish: (args) => withScratch((scratch) => finishSlices(runProcess, { ...atOf(args), scratch })),
  },
});
