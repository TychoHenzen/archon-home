import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { publishDiscoveries, runProcess } from "./discoveries.mjs";

export function shareDiscoveries({ queue, repository, dir, number, limit }) {
  if (limit) {
    return { discoveries: 0, problem: "" };
  }
  const folder = join(dir, "discoveries");
  const runId = process.env.WORKFLOW_ID ?? "unknown";
  try {
    const shared = publishDiscoveries(runProcess, { repository, issue: number, queue, runId, folder, scratch: dir });
    setAside(folder, number);
    return { discoveries: shared.discoveries, problem: "" };
  } catch (error) {
    return { discoveries: 0, problem: `the discoveries stayed in ${folder}: ${error.message.trim()}` };
  }
}

export function setAside(folder, number) {
  const aside = `${folder}-${number}`;
  if (existsSync(folder) && !existsSync(aside)) {
    renameSync(folder, aside);
  }
}
