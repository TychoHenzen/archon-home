// Runs this checkout's own workflows through Archon: their dry-run fixtures
// (`archon workflow test`) and the validator (`archon validate workflows`),
// the two checks CI runs on every pull request.
//
// Archon finds fixtures in the pack installed under ~/.archon/workflows, not in
// the folder a command runs from, and `workflow test` takes no
// --workflow-source. So `archon workflow test pbi-build-queue` in a branch's
// worktree runs the installed pack's fixtures, and a new fixture file on the
// branch is never run. This script gives Archon a home of its own that holds
// a copy of this checkout's pack and nothing else, with the claude provider
// Archon needs to load any workflow, and runs both commands against it.
//
// The validator's warnings are compared with validator-owned.json: warnings
// that another issue owns do not fail the check, any other warning and any
// error does.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = resolve(HERE, "..", "..");
const OWNED_FILE = join(HERE, "validator-owned.json");
const PROVIDER = "archon-provider-claude.exe";

// Names the shape of a validator warning without its wording: `bare` and
// `quoted` are the two ways a bash node can use $node.output unsafely, and any
// other warning is named by the part of the workflow it checks (`stops`).
export function kindOf(issue) {
  if (issue.code === "shell_output_ref") {
    return /wrapping/u.test(issue.message) ? "quoted" : "bare";
  }
  return issue.code ?? issue.field ?? "other";
}

// `archon validate workflows --json` prints one result per workflow:
// { workflowName, valid, issues: [{ level, code, nodeId, field, message, hint }] }.
export function readReport(text) {
  const start = text.indexOf("{");
  const report = JSON.parse(start < 0 ? text : text.slice(start));
  if (!Array.isArray(report.results)) {
    throw new Error("the validator's reply has no results");
  }
  return report;
}

// Splits a report into what must be fixed and what another issue owns.
// Each owned entry covers one warning with the same workflow, node and kind,
// so a second warning in a node that is already listed is not covered.
// `cleared` names the entries that no warning used: their warning is gone, and
// the entry can be deleted.
export function judge(report, owned) {
  const spare = owned.map((entry) => ({ entry, used: false }));
  const verdict = { workflows: report.results.length, errors: [], unowned: [], owned: [], cleared: [] };
  for (const result of report.results) {
    for (const issue of result.issues ?? []) {
      const warning = {
        workflow: result.workflowName,
        node: issue.nodeId ?? "",
        kind: kindOf(issue),
        message: issue.message,
        hint: issue.hint ?? "",
      };
      if (issue.level === "error") {
        verdict.errors.push(warning);
        continue;
      }
      const match = spare.find(
        ({ entry, used }) => !used && entry.workflow === warning.workflow && entry.node === warning.node && entry.kind === warning.kind,
      );
      if (match) {
        match.used = true;
        verdict.owned.push({ ...warning, issue: match.entry.issue });
      } else {
        verdict.unowned.push(warning);
      }
    }
    if (result.valid === false && !(result.issues ?? []).some((issue) => issue.level === "error")) {
      verdict.errors.push({ workflow: result.workflowName, node: "", kind: "invalid", message: "the workflow is not valid", hint: "" });
    }
  }
  verdict.cleared = spare.filter(({ used }) => !used).map(({ entry }) => entry);
  return verdict;
}

const where = (item) => `${item.workflow}${item.node ? ` / ${item.node}` : ""} (${item.kind})`;

export function describe(verdict, ownedFile = "archon-shared/scripts/validator-owned.json") {
  const lines = [];
  const note = (heading, items) => {
    if (items.length === 0) {
      return;
    }
    lines.push(heading);
    for (const item of items) {
      lines.push(`  ${where(item)}: ${item.message}`);
      if (item.hint) {
        lines.push(`    ${item.hint}`);
      }
    }
  };
  note(`The validator reports ${verdict.errors.length} error(s):`, verdict.errors);
  note(
    `The validator prints ${verdict.unowned.length} warning(s) that no issue owns. Fix each one, or list it in ${ownedFile} with the issue that owns it:`,
    verdict.unowned,
  );
  if (verdict.cleared.length > 0) {
    lines.push(`${verdict.cleared.length} warning(s) listed in ${ownedFile} are gone. Delete these entries:`);
    for (const entry of verdict.cleared) {
      lines.push(`  ${where(entry)}, issue #${entry.issue}`);
    }
  }
  const failed = verdict.errors.length + verdict.unowned.length;
  lines.push(
    `${failed === 0 ? "ok" : "FAILED"}: ${verdict.workflows} workflows, ${verdict.errors.length} error(s), ` +
      `${verdict.unowned.length} unowned warning(s), ${verdict.owned.length} warning(s) owned by another issue.`,
  );
  return { text: lines.join("\n"), ok: failed === 0 };
}

export function readOwned(file = OWNED_FILE) {
  const owned = JSON.parse(readFileSync(file, "utf8")).owned;
  if (!Array.isArray(owned)) {
    throw new Error(`${file} has no "owned" list`);
  }
  for (const entry of owned) {
    for (const field of ["issue", "workflow", "node", "kind"]) {
      if (entry[field] === undefined || entry[field] === "") {
        throw new Error(`${file} has an entry without "${field}": ${JSON.stringify(entry)}`);
      }
    }
  }
  return owned;
}

// What archon needs around it. `run(args, { cwd, env })` returns spawnSync's
// { status, stdout, stderr }; the default starts the real archon.
export function realRun(args, options) {
  return spawnSync("archon", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options });
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The provider comes from a GitHub release, which a busy runner can refuse
// for a moment, so it is asked for up to three times.
function addProvider(home, run, env, pause) {
  const attempts = 3;
  for (let attempt = 1; ; attempt += 1) {
    const added = run(["provider", "add", "claude"], { env: archonEnv(home, env) });
    if (added.status === 0) {
      return;
    }
    if (attempt === attempts) {
      throw new Error(`archon provider add claude failed after ${attempts} tries: ${String(added.stderr || added.stdout).trim()}`);
    }
    pause(attempt * 5000);
  }
}

// The file that marks a home this script made. Every run empties the home's
// workflows folder, so it does that only where the marker says an earlier run
// of this script made the folder, never in an Archon home a maintainer uses.
export const HOME_MARKER = ".pack-check-home";

// Empties the home's workflows folder and marks the home as the script's own.
// A folder with files in it and no marker was not made by this script, so it
// is refused untouched: the files in it may be installed packs.
function claimWorkflows(home) {
  const workflows = join(home, "workflows");
  const held = existsSync(workflows) ? readdirSync(workflows) : [];
  if (held.length > 0 && !existsSync(join(home, HOME_MARKER))) {
    throw new Error(
      `${workflows} holds ${held.join(", ")}, which pack-check.mjs did not make, so it is left as it is. ` +
        "Give --home a new or empty folder, or leave --home out.",
    );
  }
  rmSync(workflows, { recursive: true, force: true });
  mkdirSync(workflows, { recursive: true });
  writeFileSync(join(home, HOME_MARKER), "Made by archon-shared/scripts/pack-check.mjs, which empties workflows/ here on every run.\n");
}

// A home that holds a copy of `pack` as its only workflows, and the provider.
// A `home` that already has the provider keeps it, so CI sets it up once for
// both checks. Returns the folder to give archon as ARCHON_HOME.
export function prepareHome({ pack = PACK, home, run = realRun, env = process.env, pause = sleep }) {
  const target = join(home, "workflows", basename(pack));
  claimWorkflows(home);
  cpSync(pack, target, { recursive: true, filter: (source) => basename(source) !== ".git" });
  if (!existsSync(join(home, "plugins", PROVIDER))) {
    addProvider(home, run, env, pause);
  }
  return home;
}

// DO_NOT_TRACK keeps a throwaway home from reporting to Archon's telemetry.
export function archonEnv(home, env = process.env) {
  return { ...env, ARCHON_HOME: home, DO_NOT_TRACK: "1" };
}

function withHome(options, work) {
  const given = options.home && options.home !== "";
  const home = given ? resolve(options.home) : mkdtempSync(join(tmpdir(), "dod-guard-pack-check-"));
  try {
    prepareHome({ pack: options.pack ?? PACK, home, run: options.run, env: options.env, pause: options.pause });
    return work(home);
  } finally {
    if (!given) {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

// Every fixture of this checkout's pack, or the ones of one workflow.
export function checkFixtures(options = {}) {
  const run = options.run ?? realRun;
  return withHome(options, (home) => {
    const args = ["workflow", "test", ...(options.only ? [options.only] : [])];
    const result = run(args, { cwd: options.cwd, env: archonEnv(home, options.env) });
    const out = `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd();
    return { out, code: result.status === 0 ? 0 : 1 };
  });
}

// The validator over this checkout's pack, judged against validator-owned.json.
export function checkValidator(options = {}) {
  const run = options.run ?? realRun;
  const pack = options.pack ?? PACK;
  const owned = readOwned(options.ownedFile);
  return withHome(options, (home) => {
    const result = run(["validate", "workflows", "--json", "--workflow-source", pack], {
      cwd: options.cwd,
      env: archonEnv(home, options.env),
    });
    let report;
    try {
      report = readReport(String(result.stdout ?? ""));
    } catch (error) {
      return { out: `The validator's reply could not be read: ${error.message}\n${String(result.stderr ?? "").trim()}`, code: 1 };
    }
    const verdict = describe(judge(report, owned));
    return { out: verdict.text, code: verdict.ok ? 0 : 1 };
  });
}

function fixturesCommand({ home, only }) {
  return checkFixtures({ home, only });
}

function validateCommand({ home }) {
  return checkValidator({ home });
}

// Both checks, one home, and both run even when the first one fails.
function allCommand({ home, only }) {
  return withHome({ home }, (shared) => {
    const fixtures = checkFixtures({ home: shared, only });
    const validator = checkValidator({ home: shared });
    return {
      out: `== fixtures ==\n${fixtures.out}\n\n== validator ==\n${validator.out}`,
      code: fixtures.code === 0 && validator.code === 0 ? 0 : 1,
    };
  });
}

runCli({
  url: import.meta.url,
  name: "pack-check.mjs",
  commands: { fixtures: fixturesCommand, validate: validateCommand, all: allCommand },
});
