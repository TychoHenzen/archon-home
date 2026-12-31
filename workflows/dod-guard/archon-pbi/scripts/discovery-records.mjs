import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The line an issue pbi-discovery-queue filed carries for each record it came
// from, so a pass that stopped half way finds the issue again. refine and
// refine-spec keep these lines, and the build queue reads them to take the
// owner's issues before discovery's (route-next.mjs). The trailing space keeps
// the discoveries comment's own marker, `<!-- pbi-discoveries -->`, out.
const FILED = "<!-- pbi-discovery ";
export const refMarker = (ref) => `${FILED}${ref} -->`;
export const discoveryFiled = (body) => String(body ?? "").includes(FILED);
// The refs of the marker lines a body carries, in order.
export const markedRefs = (body) =>
  [...String(body ?? "").matchAll(/^<!-- pbi-discovery (\d+\/\d+\/\d+) -->[ \t]*$/gmu)].map((found) => found[1]);
export const LIMITS = { title: 120, places: 3, place: 150, evidence: 600, effect: 200, reason: 200 };
export const oneLine = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
export const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 3)}...` : text);

// The JSON in `text`, or null when it holds none.
export function jsonOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const notARecord = (raw, title) => raw === null || typeof raw !== "object" || Array.isArray(raw) || title === "";

const placesOf = (where) =>
  (Array.isArray(where) ? where : [where])
    .map((place) => clip(oneLine(place).replaceAll("`", "'"), LIMITS.place))
    .filter(Boolean)
    .slice(0, LIMITS.places);

// One record file a stage wrote. A file that is not the agreed shape is kept
// as text, so a badly written record still reaches the deciding session.
export function recordOf(name, text) {
  const raw = jsonOf(text);
  const title = clip(oneLine(raw?.title), LIMITS.title);
  if (notARecord(raw, title)) {
    const evidence = clip(String(text).trim(), LIMITS.evidence);
    return { title: `Unreadable discovery record ${name}`, where: [], evidence, effect: "unknown", decision: null };
  }
  const where = placesOf(raw.where);
  return {
    title,
    where,
    evidence: clip(String(raw.evidence ?? "").trim(), LIMITS.evidence),
    effect: clip(oneLine(raw.effect), LIMITS.effect) || "not stated",
    decision: null,
  };
}

export function readRecordFiles(folder) {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => recordOf(name, readFileSync(join(folder, name), "utf8")));
}

