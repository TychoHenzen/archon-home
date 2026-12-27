import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { readManifest, scopedTools } from "./scoped-files.mjs";
import { serveTools } from "./stdio.mjs";

const LIMIT = 4 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function outputFile(outputs, scope) {
  if (!Object.hasOwn(outputs, scope) || !isAbsolute(outputs[scope])) throw new Error("Unknown output file");
  const file = normalize(outputs[scope]);
  const parent = dirname(file);
  if (realpathSync(parent) !== parent) throw new Error("Linked output directory");
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1 || realpathSync(file) !== file)) {
    throw new Error("Linked output file");
  }
  return { file, parent, existing };
}

function save({ file, parent, existing }, text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > LIMIT) throw new Error("Invalid output text");
  if (!existing) {
    writeFileSync(file, text, { flag: "wx" });
    return "Saved";
  }
  const temp = mkdtempSync(join(parent, ".archon-edit-"));
  try {
    const staged = join(temp, "text");
    writeFileSync(staged, text, { flag: "wx", mode: existing.mode });
    renameSync(staged, file);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return "Saved";
}

export function writeText(outputs, { scope, text }) {
  return save(outputFile(outputs, scope), text);
}

export function replaceText(outputs, { scope, before, after }) {
  if (typeof before !== "string" || !before || typeof after !== "string") {
    throw new Error("Expected exact replacement text");
  }
  const output = outputFile(outputs, scope);
  if (!output.existing || output.existing.size > LIMIT) throw new Error("Expected an existing text file");
  const original = decoder.decode(readFileSync(output.file));
  if (original.includes("\r\n") && !original.replaceAll("\r\n", "").includes("\n")) {
    before = before.replace(/\r?\n/gu, "\r\n");
    after = after.replace(/\r?\n/gu, "\r\n");
  }
  const start = original.indexOf(before);
  if (start === -1 || original.indexOf(before, start + 1) !== -1) throw new Error("Expected exactly one match");
  return save(output, original.slice(0, start) + after + original.slice(start + before.length));
}

// The device names Windows reserves, with the superscript digits it also
// takes after COM and LPT.
const DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/iu;

export function pathParts(path) {
  if (typeof path !== "string" || path.split("/").some((part) =>
    !part || part === "." || part === ".." || part.toLowerCase() === ".git"
    || /[<>:"\\|?*\x00-\x1f]|[. ]$/u.test(part)
    || DEVICE.test(part.split(".")[0].trimEnd())
  )) throw new Error("Expected a safe relative path");
  return path.split("/");
}

export function writeReplacement({ checkout, target, directory }, { path, text }) {
  if (typeof text !== "string" || Buffer.byteLength(text) > LIMIT) throw new Error("Invalid output text");
  const parts = pathParts(target);
  if (directory) parts.push(...pathParts(path));
  else if (path !== undefined) throw new Error("The replacement is a single file");
  const name = parts.pop();
  let parent = checkout;
  for (const part of parts) {
    if (realpathSync(parent) !== parent) throw new Error("Linked output directory");
    const child = join(parent, part);
    if (!lstatSync(child, { throwIfNoEntry: false })) mkdirSync(child);
    if (!lstatSync(child).isDirectory()) throw new Error("Expected an unlinked output directory");
    parent = child;
  }
  return writeText({ replacement: join(parent, name) }, { scope: "replacement", text });
}

export function editTools({ read, write = {}, replace = {}, replacement }) {
  const fields = (names) => Object.fromEntries(names.map((name) => [name, { type: "string" }]));
  const tool = (name, description, scopes, names, run, failure) => ({
    definition: {
      name, description,
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: "object",
        properties: { scope: { type: "string", enum: Object.keys(scopes) }, ...fields(names) },
        required: ["scope", ...names],
        additionalProperties: false,
      },
    },
    run: (args) => ({ type: "text", text: run(scopes, args) }),
    failure,
  });
  const tools = scopedTools(read);
  if (Object.keys(write).length) tools.push(tool(
    "write_text", "Save the full text of one declared output file.", write, ["text"], writeText,
    "Output file is outside the available scope, linked, or exceeds its size limit.",
  ));
  if (Object.keys(replace).length) tools.push(tool(
    "replace_text", "Replace one exact occurrence in a declared existing file.", replace, ["before", "after"],
    replaceText,
    "Replacement needs exactly one match in a permitted, unlinked text file.",
  ));
  if (replacement) {
    const names = replacement.directory ? ["path", "text"] : ["text"];
    tools.push({
      definition: {
        name: "write_replacement",
        description: replacement.directory
          ? "Save one UTF-8 file at a path relative to the selected replacement directory."
          : "Save the full replacement text at the selected file.",
        annotations: { readOnlyHint: false },
        inputSchema: { type: "object", properties: fields(names), required: names, additionalProperties: false },
      },
      run: (args) => ({ type: "text", text: writeReplacement(replacement, args) }),
      failure: "Replacement must stay inside the selected target and cannot write through links.",
    });
  }
  return tools;
}

if (import.meta.main) {
  const scopes = readManifest(process.env.ARTIFACTS_DIR, process.argv[2]);
  if (scopes.replacement) {
    const { checkout, target } = scopes.replacement;
    if (lstatSync(join(checkout, ...pathParts(target)), { throwIfNoEntry: false })) {
      throw new Error("The replacement target must be removed before the writer starts");
    }
  }
  await serveTools("scoped-edit", editTools(scopes));
}
