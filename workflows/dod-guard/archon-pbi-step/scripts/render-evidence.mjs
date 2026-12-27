import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { serveTools } from "../../archon-shared/mcp/stdio.mjs";

const EVIDENCE_PATH = /^(?:examples\.md|frames\.md|(?:before|after)\/\d{2,}-[a-z0-9][a-z0-9-]{0,40}\.png)$/u;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const TOOL = {
  name: "read_render_evidence",
  description: "Read this issue’s examples.md, frames.md, or one before/ or after/ PNG from frames.md.",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string", description: "Relative evidence path, e.g. after/00-wide.png" } },
    required: ["path"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

function readInside(root, path) {
  const expected = join(root, path);
  if (realpathSync(expected) !== expected) throw new Error("Evidence must not be a link or alias");
  const stat = statSync(expected);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES) {
    throw new Error("Evidence must be an unlinked regular file under 16 MiB");
  }
  return readFileSync(expected);
}

export function evidenceAt(artifacts, path) {
  if (!isAbsolute(artifacts ?? "")) throw new Error("Missing run artifacts directory");
  if (typeof path !== "string" || !EVIDENCE_PATH.test(path)) throw new Error("Not a render evidence path");
  const root = realpathSync(artifacts);
  const issue = readInside(root, "pbi/render/active-issue").toString("utf8").trim();
  if (!/^[1-9]\d*$/u.test(issue)) throw new Error("Missing active render issue");
  const bytes = readInside(root, `pbi/render/${issue}/${path}`);
  if (!path.endsWith(".png")) return { type: "text", text: bytes.toString("utf8") };
  if (!bytes.subarray(0, PNG.length).equals(PNG)) throw new Error("Evidence frame is not a PNG");
  return { type: "image", data: bytes.toString("base64"), mimeType: "image/png" };
}

if (import.meta.main) {
  await serveTools("render-evidence", [{
    definition: TOOL,
    run: ({ path }) => evidenceAt(process.env.ARTIFACTS_DIR, path),
    failure: "Cannot read that file as evidence for the active issue.",
  }]);
}
