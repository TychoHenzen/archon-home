// The full source stays in refinement-input.json. An explicit Request needs
// no second copy of the complete body in the new spec; plain issues do.
import { sectionOf } from "./spec-body.mjs";

const REQUEST = "## Request";
const quoted = (text) => text.split("\n").map((line) => `> ${line}`).join("\n");
const alreadyQuoted = (content) => content.split("\n").filter((line) => line.trim())
  .every((line) => line.startsWith(">"));
const DISCOVERY = /<!-- pbi-discovery \d+\/\d+\/\d+ -->/gu;

function preserveDiscoveryMarkers(quote, original) {
  const markers = [...new Set(original.match(DISCOVERY) ?? [])];
  const missing = markers.filter((marker) => !quote.includes(marker));
  return missing.length ? `${quote}\n> \n${missing.map((marker) => `> ${marker}`).join("\n")}` : quote;
}

export function requestQuoteOf(body) {
  const original = String(body ?? "").replaceAll("\r\n", "\n");
  const section = sectionOf(original, REQUEST);
  const content = section.split("\n").slice(1).join("\n").trim();
  if (!content) return null;
  const quote = alreadyQuoted(content) ? section : `${REQUEST}\n\n${quoted(content)}`;
  return preserveDiscoveryMarkers(quote, original);
}
