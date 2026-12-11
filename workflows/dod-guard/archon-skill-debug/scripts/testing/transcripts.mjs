// Claude Code transcripts named after their sessions, in a folder the
// transcript lookup reads for the length of one test.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../../archon-shared/scripts/testing.mjs";

const ROOT = "SKILL_DEBUG_TRANSCRIPTS";

function bashStep(command) {
  const call = { type: "tool_use", name: "Bash", input: { command } };
  return { type: "assistant", message: { content: [call] } };
}

// A prompt, then `tools` Bash steps.
function writeTranscript(dir, session, tools) {
  const prompt = {
    type: "user",
    message: { content: `Refine the issue (${session}).` },
    timestamp: "2026-12-01T10:00:00Z",
  };
  const steps = Array.from({ length: tools }, (_, i) =>
    bashStep(`echo ${session} step ${i + 1}`),
  );
  const lines = [prompt, ...steps].map((record) => JSON.stringify(record));
  writeFileSync(join(dir, `${session}.jsonl`), `${lines.join("\n")}\n`);
}

function restore(value) {
  if (value === undefined) {
    delete process.env[ROOT];
    return;
  }
  process.env[ROOT] = value;
}

// One transcript per entry of { <session>: <number of Bash steps> }.
export function transcripts(t, sessions) {
  const root = scratch(t, "contrast-");
  mkdirSync(join(root, "proj"), { recursive: true });
  for (const [session, tools] of Object.entries(sessions)) {
    writeTranscript(join(root, "proj"), session, tools);
  }
  const before = process.env[ROOT];
  process.env[ROOT] = root;
  t.after(() => restore(before));
  return root;
}
