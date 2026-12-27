import { readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { serveTools } from "./stdio.mjs";

const BYTE_LIMIT = 4 * 1024 * 1024;
const RESPONSE_LIMIT = 192 * 1024;
const MATCH_LIMIT = 40;
const decoder = new TextDecoder("utf-8", { fatal: true });

function scopedPath(scopes, scope, path = "") {
  if (!Object.hasOwn(scopes, scope)) throw new Error("Unknown file scope");
  const source = scopes[scope];
  const root = typeof source === "string" ? source : source.root;
  if (!isAbsolute(root)) throw new Error("Unknown file scope");
  if (typeof path !== "string" || (path !== "" && path.split("/").some(part =>
    !part || part === "." || part === ".." || part.toLowerCase() === ".git" || /[:\\\0]/u.test(part)
  ))) throw new Error("Expected a relative path inside the scope");
  if (source.tracked && path && !trackedPath(source.tracked, path)) throw new Error("Path is not tracked");
  const expected = normalize(join(root, path));
  if (realpathSync(expected) !== expected) throw new Error("Links and aliases are not allowed");
  return expected;
}

function trackedPath(tracked, path) {
  return tracked.some((name) => name === path || name.startsWith(`${path}/`));
}

function fileText(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > BYTE_LIMIT) {
    throw new Error("File is outside the reader limits");
  }
  return decoder.decode(readFileSync(file));
}

export function readText(scopes, { scope, path, startLine = 1, lineCount = 250 }) {
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(lineCount)
      || lineCount < 1 || lineCount > 500) throw new Error("Invalid line range");
  return fileText(scopedPath(scopes, scope, path)).split(/\r?\n/u)
    .slice(startLine - 1, startLine - 1 + lineCount).join("\n").slice(0, RESPONSE_LIMIT);
}

export function listFiles(scopes, { scope, path = "" }) {
  const location = scopedPath(scopes, scope, path);
  if (statSync(location).isFile()) return ["."];
  const tracked = scopes[scope].tracked;
  return readdirSync(location, { withFileTypes: true })
    .filter((entry) => entry.name.toLowerCase() !== ".git" && (entry.isDirectory() || entry.isFile()))
    .filter((entry) => !tracked || trackedPath(tracked, path ? `${path}/${entry.name}` : entry.name))
    .map((entry) => entry.name + (entry.isDirectory() ? "/" : ""))
    .sort().slice(0, 1000);
}

// The first lines of one file that match a JavaScript regular expression,
// each as "<line number>:<line>". Node does the search itself: until
// 2026-12-28 this started ripgrep, which neither the queue machine nor CI
// has on its PATH, so every search a session made failed.
// ASSUMPTION: the pattern is the node's own session's, over one file of at
// most 4 MiB, so a pattern slow enough to matter is not guarded against.
function search(scopes, { scope, path, pattern }) {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > 512) {
    throw new Error("Invalid search pattern");
  }
  let matcher;
  try {
    matcher = new RegExp(pattern, "u");
  } catch (error) {
    throw new Error(`Invalid search pattern: ${error.message}`);
  }
  const found = [];
  for (const [index, line] of fileText(scopedPath(scopes, scope, path)).split(/\r?\n/u).entries()) {
    if (matcher.test(line)) found.push(`${index + 1}:${line}`);
    if (found.length === MATCH_LIMIT) break;
  }
  return found.join("\n").slice(0, RESPONSE_LIMIT);
}

export function scopedTools(scopes) {
  const path = { type: "string", description: "Relative path. Omit for a scope that is one file or to list its root." };
  const scope = { type: "string", enum: Object.keys(scopes) };
  const tool = (name, description, properties, required, run) => ({
    definition: {
      name, description, annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object", properties: { scope, path, ...properties }, required: ["scope", ...required],
        additionalProperties: false,
      },
    },
    run: (args) => ({ type: "text", text: run(scopes, args) }),
  });
  return [
    tool("read_text", "Read a bounded line range in one file.", {
      startLine: { type: "integer", minimum: 1 }, lineCount: { type: "integer", minimum: 1, maximum: 500 },
    }, [], readText),
    tool(
      "list_files", "List one directory in a declared scope.", {}, [],
      (roots, args) => listFiles(roots, args).join("\n"),
    ),
    tool(
      "search_text",
      "Search one file in a declared scope with a JavaScript regular expression; returns up to 40 matching lines.",
      { pattern: { type: "string" } }, ["pattern"], search,
    ),
  ];
}

function manifestRoot(directory, file) {
  if (!/^[a-z][a-z-]+-files\.json$/u.test(file ?? "")) {
    throw new Error("Expected a file-scope manifest in the artifacts directory");
  }
  return realpathSync(directory);
}

export function writeManifest(directory, file, scopes) {
  const path = join(manifestRoot(directory, file), file);
  rmSync(path, { force: true });
  writeFileSync(path, JSON.stringify(scopes), { flag: "wx" });
}

export function readManifest(directory, file) {
  const artifacts = manifestRoot(directory, file);
  return JSON.parse(fileText(scopedPath({ artifacts }, "artifacts", file)));
}

if (import.meta.main) {
  await serveTools("scoped-files", scopedTools(readManifest(process.env.ARTIFACTS_DIR, process.argv[2])));
}
