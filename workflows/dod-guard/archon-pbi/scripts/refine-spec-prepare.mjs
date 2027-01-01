import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requestQuoteOf } from "./refine-spec-quote.mjs";
import { writePreparationManifest } from "./refine-spec-manifest.mjs";
import { gh, refineRequestAction } from "./refine-spec-runtime.mjs";

const SPEC_FILE = "refined-spec.md";
const INPUT_FILE = "refinement-input.json";
const OTHER_ISSUES_FILE = "refinement-others.json";

export function selection(repository, issue) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository ?? "")) {
    throw new Error("Expected repository owner/name");
  }
  if (!/^[1-9]\d*$/u.test(String(issue ?? ""))) {
    throw new Error("Expected a selected issue number");
  }
  return String(issue);
}

function preparedInput(context) {
  const input = JSON.parse(context.runGh([
    "issue",
    "view",
    context.issue,
    "--repo",
    context.repository,
    "--json",
    "body,comments,labels",
  ], context.checkout));
  const requestResult = context.runRequestAction({
    dodGuard: context.guidance,
    repository: context.repository,
    issue: context.issue,
    action: "list",
  });
  if (!requestResult.ok || !Array.isArray(requestResult.requests)) {
    throw new Error(`Could not read refine requests for issue #${context.issue}`);
  }
  input.refineRequests = requestResult.requests;
  input.requestQuote = requestQuoteOf(input.body);
  return input;
}

export function prepare(
  { repository, issue, dir, repo, dodGuard },
  runGh = gh,
  runRequestAction = refineRequestAction,
) {
  const selectedIssue = selection(repository, issue);
  const artifacts = realpathSync(dir);
  const checkout = realpathSync(repo);
  const guidance = realpathSync(dodGuard);
  const source = join(artifacts, INPUT_FILE);
  const otherIssues = join(artifacts, OTHER_ISSUES_FILE);
  const input = preparedInput({
    issue: selectedIssue,
    repository,
    checkout,
    guidance,
    runGh,
    runRequestAction,
  });
  writeFileSync(source, `${JSON.stringify(input, null, 2)}\n`, "utf8");
  writePreparationManifest({
    artifacts,
    checkout,
    guidance,
    otherIssues,
    source,
  });
  return join(artifacts, INPUT_FILE);
}

export function prepareCommand(args, runGh = gh, runRequestAction = refineRequestAction) {
  return prepare({ ...args, dodGuard: args["dod-guard"] }, runGh, runRequestAction);
}
