// The stages one repository's dispatch run starts, and the trigger bindings
// that start them (pbi-dispatch).
//
// A stage is a workflow the repository used to start from its own timer. The
// dispatch run starts it through the same binding file instead, so the stage
// keeps its resource, capacity, overlap rule and inputs, and its runs stay
// top-level runs that daily-review and the console list as before.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DISPATCH_WORKFLOW = "pbi-dispatch";

// The order is the order the stages start in: the merge queue first, so work
// that is nearly finished is not held up by work that has not started.
// gate "pick" stages start when their own preview pick finds a root; gate
// "interval" stages start when their binding's interval has passed since the
// dispatch run last started them. `limit` names the input a queue's pick
// reads as --todo-limit or --merge-limit.
export const STAGES = [
  { name: "merge", workflow: "pbi-merge-queue", gate: "pick" },
  { name: "build", workflow: "pbi-build-queue", gate: "pick", limit: "merge_limit" },
  { name: "refine", workflow: "pbi-refine-queue", gate: "pick", limit: "todo_limit" },
  { name: "discovery", workflow: "pbi-discovery-queue", gate: "interval" },
  { name: "follow-up", workflow: "pbi-follow-up-queue", gate: "interval" },
  { name: "upkeep", workflow: "pbi-upkeep-queue", gate: "interval" },
  { name: "metrics", workflow: "pbi-metrics", gate: "interval" },
  { name: "cleanup", workflow: "worktree-cleanup", gate: "interval" },
  { name: "review", workflow: "daily-review", gate: "interval" },
];

export const triggersFolder = (env = process.env) => join(env.ARCHON_HOME || join(homedir(), ".archon"), "triggers");

// Windows names a folder without regard to case, and a binding may spell its
// folder with either kind of slash.
const sameFolder = (a, b) => resolve(String(a)).toLowerCase() === resolve(String(b)).toLowerCase();

const stageOf = (workflow) => STAGES.find((stage) => stage.workflow === workflow) ?? null;

function readBinding(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// The bindings in `dir` that start a stage from the checkout `cwd`, one entry
// per stage in STAGES' order. A file that does not read, a binding of another
// folder and one of a workflow that is no stage are passed over. Throws when
// two bindings start one stage from the same folder, because the run could
// not say which of them the owner meant.
export function stageBindings(dir, cwd) {
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
  const found = new Map();
  for (const name of names.sort()) {
    const file = join(dir, name);
    const { binding, schedule } = readBinding(file) ?? {};
    const stage = stageOf(binding?.launch?.workflowName);
    if (!stage || !sameFolder(binding.launch.cwd ?? "", cwd)) {
      continue;
    }
    if (found.has(stage.name)) {
      throw new Error(`${found.get(stage.name).file} and ${file} both start the ${stage.name} stage from ${cwd}`);
    }
    found.set(stage.name, {
      ...stage,
      id: binding.bindingId,
      file,
      intervalSeconds: schedule?.intervalSeconds ?? null,
      inputs: binding.launch.inputs ?? {},
    });
  }
  return STAGES.flatMap(({ name }) => (found.has(name) ? [found.get(name)] : []));
}

// The stages the run dispatches: all that have a binding, or the ones the
// `stages` input lists (names split by commas or spaces). A listed stage that
// is no stage, or has no binding here, is an error and not a silent skip, so
// a stage the owner switched on never just fails to start.
export function chosenStages(found, listed = "") {
  const wanted = String(listed).split(/[\s,]+/u).filter(Boolean);
  if (wanted.length === 0) {
    return found;
  }
  const known = STAGES.map(({ name }) => name);
  const unknown = wanted.filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    throw new Error(`no stage is named ${unknown.join(", ")}; the stages are ${known.join(", ")}`);
  }
  const missing = wanted.filter((name) => !found.some((stage) => stage.name === name));
  if (missing.length > 0) {
    throw new Error(`no binding in the triggers folder starts the ${missing.join(", ")} stage from this checkout`);
  }
  return found.filter(({ name }) => wanted.includes(name));
}

// A queue input as the queue's pick reads it: the binding's own value when it
// sets one, else the default its workflow file declares, which is the one
// place the number lives.
export function inputOf(stage, name, pack) {
  if (stage.inputs[name] !== undefined) {
    return String(stage.inputs[name]);
  }
  const file = join(pack, `archon-${stage.workflow}`, `${stage.workflow}.yaml`);
  const pattern = new RegExp(`^  ${name}:\\s*\\n\\s+default:\\s*"?([^"\\n]+)"?`, "mu");
  const declared = pattern.exec(readFileSync(file, "utf8"));
  if (!declared) {
    throw new Error(`${file} declares no default for the input ${name}`);
  }
  return declared[1].trim();
}
