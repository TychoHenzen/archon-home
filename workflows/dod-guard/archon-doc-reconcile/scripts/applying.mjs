import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { readJson } from "./claims.mjs";

const DESCRIPTION = /("description"\s*:\s*)("(?:[^"\\]|\\.)*")/;

function change(lines, { kind, target }, replacement) {
  const { startLine, endLine, text } = target;
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
      || startLine < 1 || startLine > endLine || endLine > lines.length) return false;
  const index = startLine - 1;
  const count = endLine - index;
  if (target.file.endsWith(".json")) {
    const match = DESCRIPTION.exec(lines[index]);
    if (count !== 1 || !match || JSON.parse(match[2]) !== text) return false;
    if (kind === "point") {
      lines[index] = lines[index].replace(DESCRIPTION, (_whole, key) => key + JSON.stringify(replacement));
    } else {
      const after = lines[index].slice(match.index + match[0].length).trim();
      if (lines[index].slice(0, match.index).trim() || (after && after !== ",")) return false;
      lines.splice(index, 1);
    }
  } else {
    if (lines.slice(index, endLine).join("\n") !== text) return false;
    lines.splice(index, count, ...(kind === "point" ? [replacement] : []));
  }
  return true;
}

export function apply({ dir, repo, reply }) {
  const { actions } = readJson(join(dir, "plan.json"));
  const links = new Map();
  for (const { id, replacement } of JSON.parse(reply).links) {
    if (links.has(id)) throw new Error(`Duplicate proposed action: ${id}`);
    links.set(id, replacement);
  }
  const root = realpathSync(repo);
  const files = new Map();
  for (const action of actions) {
    const { file } = action.target;
    if (!/\.(md|json)$/.test(file) || isAbsolute(file)) continue;
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(action);
  }
  let edited = 0;
  for (const [file, edits] of files) {
    const target = join(root, file);
    if (!existsSync(target)) continue;
    const path = realpathSync(target);
    const scoped = relative(root, path);
    if (scoped === ".." || scoped.startsWith(".." + sep) || isAbsolute(scoped)
        || scoped !== file.replaceAll("/", sep)) continue;
    const original = readFileSync(path, "utf8");
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    let lines = original.split(eol);
    for (const action of edits.sort((left, right) => right.target.startLine - left.target.startLine)) {
      const replacement = links.get(action.id);
      if (action.kind !== "delete" && (action.kind !== "point" || typeof replacement !== "string"
          || !replacement.trim() || /[\r\n\0]/.test(replacement))) continue;
      const next = [...lines];
      if (!change(next, action, replacement)) continue;
      if (file.endsWith(".json")) {
        try { JSON.parse(next.join(eol)); } catch { continue; }
      }
      lines = next;
    }
    const next = lines.join(eol);
    if (next === original) continue;
    writeFileSync(path, next);
    edited++;
  }
  return edited;
}
