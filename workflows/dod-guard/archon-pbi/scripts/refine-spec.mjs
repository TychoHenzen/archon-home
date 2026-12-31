import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../../archon-shared/scripts/cli.mjs";
import { addressedRequest, clearAddressedRequest } from "./refine-spec-request.mjs";
import { prepareCommand, selection } from "./refine-spec-prepare.mjs";
import { publishSpec } from "./refine-spec-publish.mjs";
import { requestRestoredFile } from "./refine-spec-restore.mjs";
import { gh, refineRequestAction } from "./refine-spec-runtime.mjs";
import { validateSpec } from "./refine-spec-validation.mjs";

export { prepare, prepareCommand } from "./refine-spec-prepare.mjs";
export { validateSpec } from "./refine-spec-validation.mjs";

const SPEC_FILE = "refined-spec.md";
const INPUT_FILE = "refinement-input.json";

function summary(issue, addressed) {
  const intro = `Issue #${issue} has a validated refined spec, applied and read back`;
  if (!addressed) return `${intro}.`;
  return `${intro}; refine request ${addressed.commentId} is clear.`;
}

function advancedResult(issue, addressed) {
  return JSON.stringify({
    outcome: "advanced",
    blocked: "",
    unblocks_when: "",
    question: "",
    summary: summary(issue, addressed),
  });
}

export function apply({ repository, issue, dir, dodGuard }, runGh = gh, runRequestAction = refineRequestAction) {
  const selectedIssue = selection(repository, issue);
  const artifacts = realpathSync(dir);
  const requestContext = { dodGuard, repository, issue: selectedIssue };
  const input = JSON.parse(readFileSync(join(artifacts, INPUT_FILE), "utf8"));
  const addressed = addressedRequest({
    dir: artifacts,
    input,
    runRequestAction,
    requestContext,
  });
  const file = requestRestoredFile({
    file: join(artifacts, SPEC_FILE), original: input.body, artifacts,
    repository, issue: selectedIssue, runGh,
  });
  publishSpec({
    file,
    dodGuard,
    issue: selectedIssue,
    repository,
    artifacts,
    runGh,
  });
  clearAddressedRequest({ addressed, runRequestAction, requestContext });
  return advancedResult(selectedIssue, addressed);
}

runCli({
  url: import.meta.url,
  name: "refine-spec.mjs",
  commands: {
    prepare: prepareCommand,
    apply: (args) => apply({ ...args, dodGuard: args["dod-guard"] }),
  },
});
