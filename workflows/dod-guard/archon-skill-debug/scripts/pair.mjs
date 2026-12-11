// The pair step of the contrastive mode: the newest clean run and the newest
// rework run of one stage, from archon.db, each pulled from its session
// transcript as one complete numbered trace. Run 1 is the clean run and run 2
// the rework run. The runs are read as they happened; none is started again.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
// Read only: skill-debug's transcript lookup and trace rendering, so a stage's
// trace reads like a skill's.
import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";
import { writeJson } from "./common.mjs";
import { ARCHON_DB, candidates, stageRuns } from "./stage-runs.mjs";

const lib = (file) => importDodGuard("skills", "skill-debug", "scripts", "lib", file);
const { listTranscripts, projectsRoot } = await lib("sessions.mjs");
const { readRecords } = await lib("records.mjs");
const { traceOf } = await lib("trace.mjs");
const { renderTrace } = await lib("render.mjs");

// The newest run of a kind whose transcript is still on disk.
// ASSUMPTION: an agent node's transcript is the file named after its session
// id, as Claude Code writes it; a run whose transcript is gone is passed over.
function withTranscript(transcripts, kind, runs, stage) {
  for (const run of runs) {
    const path = transcripts.get(run.session);
    if (path) {
      return { run, path };
    }
  }
  throw new Error(
    `no ${kind} run of stage ${stage} still has its transcript under ${projectsRoot()}; ` +
      `the newest, on issue #${runs[0].issue}, ran in session ${runs[0].session}`,
  );
}

// The whole session is the stage's run, so the trace spans every record.
function pullTrace(dir, stage, { run, path }, k) {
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
  const trace = traceOf(records, span, { maxSteps: Number.MAX_SAFE_INTEGER });
  const head = `stage ${stage}  run ${k} (${run.kind})  issue #${run.issue} in ${run.repository}  session ${run.session}`;
  const file = `trace-${k}.txt`;
  writeFileSync(join(dir, file), `${[head, ...renderTrace(span, trace).split("\n").slice(1)].join("\n")}\n`);
  return { k, ...run, steps: trace.counts.steps, file, transcript: path };
}

function line(run) {
  return (
    `run ${run.k}, ${run.kind}: issue #${run.issue} in ${run.repository}, ${run.workflow} run ` +
    `${run.runId.slice(0, 8)}, ${run.model ?? "model not recorded"}, ${run.steps} steps`
  );
}

export function pair({ dir, stage, db = ARCHON_DB }) {
  if (!stage) {
    throw new Error("name the stage: --input stage=<node id>, such as refine-spec");
  }
  // Both kinds are settled before any transcript is opened.
  const kinds = candidates(stageRuns({ db, stage }), stage);
  const transcripts = new Map(
    listTranscripts(projectsRoot(), Number.MAX_SAFE_INTEGER).map((entry) => [entry.session, entry.path]),
  );
  const found = [
    withTranscript(transcripts, "clean", kinds.clean, stage),
    withTranscript(transcripts, "rework", kinds.rework, stage),
  ];
  const runs = found.map((entry, i) => pullTrace(dir, stage, entry, i + 1));
  writeJson(join(dir, "pair.json"), { stage, runs });
  return runs.map(line).join("\n");
}
