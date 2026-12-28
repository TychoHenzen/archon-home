// The pair step of the contrastive mode: the newest clean run and the newest
// rework run of one stage, from archon.db, each pulled from its session
// transcript as one complete numbered trace. Run 1 is the clean run and run 2
// the rework run. The runs are read as they happened; none is started again.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// Read only: skill-debug's transcript lookup and trace rendering, so a stage's
// trace reads like a skill's.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { writeJson } from "./common.mjs";
import { ARCHON_DB, candidates, stageRuns } from "./stage-runs.mjs";

const lib = (file) =>
  importDodGuard("skills", "skill-debug", "scripts", "lib", file);
const { listTranscripts, projectsRoot } = await lib("sessions.mjs");
const { readRecords } = await lib("records.mjs");
const { traceOf } = await lib("trace.mjs");
const { renderTrace } = await lib("render.mjs");
const ALL = Number.MAX_SAFE_INTEGER;

// The newest run of a kind whose transcript is still on disk.
export function codexSessions(root) {
  const found = new Map();
  if (!existsSync(root)) return found;
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const match = /^rollout-.+-(\w{8}-\w{4}-\w{4}-\w{4}-\w{12})\.jsonl$/u.exec(entry.name);
    if (entry.isFile() && match) found.set(match[1], join(entry.parentPath, entry.name));
  }
  return found;
}

function withTranscript(transcripts, { stage, kind, runs }) {
  const run = runs.find((entry) => transcripts.has(entry.session));
  if (run) {
    return { run, path: transcripts.get(run.session) };
  }
  const [newest] = runs;
  throw new Error(
    `no ${kind} run of stage ${stage} still has its transcript under ` +
      `${projectsRoot()}; the newest, on issue #${newest.issue}, ` +
      `ran in session ${newest.session}`,
  );
}

function headOf(stage, run, k) {
  return (
    `stage ${stage}  run ${k} (${run.kind})  ` +
    `issue #${run.issue} in ${run.repository}  session ${run.session}`
  );
}

// The whole session is the stage's run, so the trace spans every record.
function pullTrace(dir, stage, { run, path, k }) {
  const records = readRecords(path);
  const span = {
    name: stage,
    form: "Archon node",
    args: "",
    timestamp: run.startedAt,
    start: 0,
    end: records.length,
    boundary: "end of transcript",
  };
  const trace = traceOf(records, span, { maxSteps: ALL });
  const body = renderTrace(span, trace).split("\n").slice(1);
  const file = `trace-${k}.txt`;
  const text = [headOf(stage, run, k), ...body].join("\n");
  writeFileSync(join(dir, file), `${text}\n`);
  const steps = trace.counts.steps;
  return { k, ...run, steps, file, transcript: path };
}

function line(run) {
  const model = run.model ?? "model not recorded";
  return (
    `run ${run.k}, ${run.kind}: issue #${run.issue} in ${run.repository}, ` +
    `${run.workflow} run ${run.runId.slice(0, 8)}, ${model}, ` +
    `${run.steps} steps`
  );
}

export function pair({ dir, stage, db = ARCHON_DB }) {
  if (!stage) {
    throw new Error(
      "name the stage: --input stage=<node id>, such as refine-spec",
    );
  }
  // Both kinds are settled before any transcript is opened.
  const kinds = candidates(stageRuns({ db, stage }), stage);
  const listed = listTranscripts(projectsRoot(), ALL);
  const transcripts = new Map(
    listed.map((entry) => [entry.session, entry.path]),
  );
  if (!process.env.SKILL_DEBUG_TRANSCRIPTS && [...kinds.clean, ...kinds.rework].some(run => run.provider === "codex")) {
    const root = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");
    for (const [id, file] of codexSessions(root)) transcripts.set(id, file);
  }
  // Both transcripts are found before either trace is written.
  const found = ["clean", "rework"].map((kind) =>
    withTranscript(transcripts, { stage, kind, runs: kinds[kind] }),
  );
  const runs = found.map((entry, i) =>
    pullTrace(dir, stage, { ...entry, k: i + 1 }),
  );
  writeJson(join(dir, "pair.json"), { stage, runs });
  return runs.map(line).join("\n");
}
