// The trigger bindings the digest lists, and the repository each run and
// binding belongs to.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { refusedIsolation } from "../../archon-shared/scripts/worker.mjs";
import { REPOSITORY } from "./decisions.mjs";
import { readJson } from "./run-files.mjs";
import { bindingOf } from "./run-nodes.mjs";

export const TRIGGERS = join(homedir(), ".archon", "triggers");

const REMOTE = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u;

export function repositoryOf(git, cwd) {
  if (!cwd || !existsSync(cwd)) return null;
  const reply = git(cwd, ["remote", "get-url", "origin"]);
  return reply.status === 0 ? (REMOTE.exec(reply.stdout.trim())?.[1] ?? null) : null;
}

export function bindingIds(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        return [readJson(join(dir, name)).binding.bindingId];
      } catch {
        return [];
      }
    });
}

export const installedOf = (run) => archonJson(run, ["workflow", "list", "--json"]).workflows.map(({ name }) => name);

export function readBindings(git, dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      try {
        const { binding, schedule } = readJson(join(dir, name));
        const launch = binding.launch ?? {};
        const isolation = launch.isolation?.kind ?? "default";
        const refused = refusedIsolation(launch.workflowName, isolation);
        return {
          id: binding.bindingId,
          workflow: launch.workflowName,
          cwd: launch.cwd,
          repository: repositoryOf(git, launch.cwd),
          intervalSeconds: schedule?.intervalSeconds ?? null,
          capacity: binding.capacity,
          overlap: binding.overlap,
          isolation,
          inputs: launch.inputs ?? {},
          resource: binding.resource,
          ...(refused ? { problem: refused } : {}),
        };
      } catch (error) {
        return { id: name, problem: `unreadable: ${error.message}` };
      }
    });
}

// The owner/name repository of each Archon project, by project id. A run
// names its project only by id (codebase_id); its listing has no repository.
// A repo project's key is owner/name; a folder project's key is not, so its
// repository is its folder's origin remote.
export function projectRepositories(run, git) {
  const { projects = [] } = archonJson(run, ["project", "list", "--json"]);
  return new Map(
    projects.flatMap(({ id, kind, key, default_cwd: cwd }) => {
      const repository = kind === "repo" && REPOSITORY.test(key ?? "") ? key : repositoryOf(git, cwd);
      return repository ? [[id, repository]] : [];
    }),
  );
}

// A run's repository: its project's, else its binding's, else null.
export const runRepository = (projects, bindings) => (run) =>
  projects.get(run.codebase_id) ?? bindings.find(({ id }) => id === bindingOf(run))?.repository ?? null;
