// What the dispatch run remembers between its fires: when it last started each
// interval stage of a repository. Losing the file once is harmless, because a
// stage with no record waits one interval before it starts (dispatch-plan.mjs).
// A file that can never be written is not, since the stage then waits at every
// fire, so a write that fails throws and fails the run.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";

// A folder of its own beside the Project snapshots (unchanged.mjs storeDir),
// or the one PBI_DISPATCH_STATE names.
export function stateDir(env = process.env) {
  if (env.PBI_DISPATCH_STATE) {
    return env.PBI_DISPATCH_STATE;
  }
  const base = env.LOCALAPPDATA || env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "archon-pbi", "dispatch");
}

const fileOf = (dir, repository) => join(dir, `${String(repository).toLowerCase().replace("/", "__")}.json`);

const objectOf = (value) => (value && typeof value === "object" ? value : {});
const listOf = (value) => (Array.isArray(value) ? value : []);

// The record of `repository`: { stages: { <name>: { at, run } } }, and a list
// `fires` of the fires that Archon has not answered yet, which dispatch-late.mjs
// describes, present only while there are some. A file that is missing or does
// not read is an empty record.
export function readState(dir, repository) {
  try {
    const state = JSON.parse(readFileSync(fileOf(dir, repository), "utf8"));
    const fires = listOf(state?.fires);
    return { stages: objectOf(state?.stages), ...(fires.length > 0 ? { fires } : {}) };
  } catch {
    return { stages: {} };
  }
}

// Saves through a partial file renamed into place, so a run that reads it at
// the same moment sees the old record or the new one.
export function writeState(dir, repository, state) {
  const file = fileOf(dir, repository);
  const partial = `${file}.${process.pid}.partial`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(partial, JSON.stringify(state));
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}
