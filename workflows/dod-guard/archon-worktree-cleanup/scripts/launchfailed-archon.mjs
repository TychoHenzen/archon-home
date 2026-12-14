// What the launch-failed pass asks Archon: which repositories it has
// registered, and what became of the run that built a locked worktree.
import { isAbsolute } from "node:path";
import { archonJson } from "../../archon-shared/scripts/archon.mjs";
import { LIVE } from "./prune.mjs";

// ASSUMPTION: Archon names a run's worktree folder task-<workflow name>-<the
// first 8 hex digits of the run id>, as the 13 worktrees of CardCleaner on
// 2026-12-12 were named; no Archon source was at hand to confirm it.
const RUN_FOLDER = /^task-(.+)-([0-9a-f]{8})$/u;

// The run statuses whose run will never build in its worktree again.
const ENDED = new Set(["failed", "cancelled"]);

const ask = (archon, args) =>
  archonJson((_command, argv) => archon(argv), args);

const isRepo = ({ kind, default_cwd: cwd }) =>
  kind === "repo" && typeof cwd === "string" && isAbsolute(cwd);

// The checkout of each repository Archon has registered.
export function registeredRepos(archon) {
  const { projects = [] } = ask(archon, ["project", "list", "--json"]);
  return projects.filter(isRepo).map(({ default_cwd: cwd }) => cwd);
}

const lookupFailure = (error) =>
  error.archonError === "not_found"
    ? { none: true }
    : { unknown: error.message };

function readRecord(record, prefix) {
  const { id, status, workflow_name: workflow } = record ?? {};
  if (!String(id).startsWith(prefix) || typeof status !== "string") {
    return { unknown: `Archon's record has no run that starts with ${prefix}` };
  }
  return { id, status, workflow };
}

// Archon's word on the run whose id starts with `prefix`: { id, status,
// workflow } from its record, { none } when it has no such run, or { unknown }
// with why it could not say. Archon finds a short id only among the runs of
// the project it is asked from, and answers not_found for another project's
// run, so it is asked from `repo`, the repository that holds the worktree.
export function runOf(archon, prefix, repo) {
  const args = ["workflow", "get", prefix, "--json", "--cwd", repo];
  let record;
  try {
    record = ask(archon, args);
  } catch (error) {
    return lookupFailure(error);
  }
  return readRecord(record, prefix);
}

// What the run's status means for its worktree.
function byStatus({ id, status }) {
  if (ENDED.has(status)) return { run: id, ended: status };
  if (LIVE.has(status)) return { keep: `run ${id} is ${status}` };
  return { keep: `run ${id} is ${status}, which is neither ended nor live` };
}

// Whether the run that built the worktree in `folder` of `repo` is gone for
// good: { run, ended } with how it ended, or { keep } with why it stays.
// ASSUMPTION: Archon writes a run's record before it builds the run's
// worktree (run f7e3d957 started at 21:38:52 and its checkout came minutes
// later), so a locked worktree whose run has no record is no build in progress.
export function builder(archon, repo, folder) {
  const named = RUN_FOLDER.exec(folder);
  if (!named) return { keep: `its folder name ${folder} does not name a run` };
  const [, workflow, prefix] = named;
  const found = runOf(archon, prefix, repo);
  if (found.unknown) {
    const asked = `Archon could not say what became of run ${prefix}`;
    return { keep: `${asked}: ${found.unknown}` };
  }
  if (found.none) return { run: prefix, ended: "no record" };
  if (found.workflow !== workflow) {
    const other = `Archon's run ${found.id} is a ${found.workflow} run`;
    return { keep: `${other}, not ${workflow}` };
  }
  return byStatus(found);
}
