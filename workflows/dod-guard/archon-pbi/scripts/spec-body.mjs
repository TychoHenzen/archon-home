// Reads the sections of a spec issue's body: its examples and the checkboxes
// of its acceptance criteria.

import { importDodGuard } from "../../archon-shared/scripts/dod-guard.mjs";

const { acceptanceCriteria } = await importDodGuard("lib", "acceptance-criteria.mjs");

const EXAMPLE = /^### (E\d+):[ \t]*(.*?)[ \t]*$/gmu;

// The section under `heading`, from that heading to the next `## ` heading,
// or "" when the body has none.
export function sectionOf(body, heading) {
  const text = String(body ?? "").replace(/\r\n/gu, "\n");
  const start = text.search(new RegExp(`^${heading}[ \\t]*$`, "mu"));
  if (start < 0) {
    return "";
  }
  const rest = text.slice(start);
  const next = rest.slice(1).search(/^## /mu);
  return (next < 0 ? rest : rest.slice(0, next + 1)).trim();
}

export const examplesOf = (body) => sectionOf(body, "## Examples");

// The text of every checkbox under `## Acceptance criteria`, checked or not.
// A build delivers these, and dod-guard's ordinary path proves each one in
// the draft pull request's body, so they are read with complete-pr's parser.
export const criteriaOf = (body) => acceptanceCriteria(body).map(({ text }) => text);

// The spec's examples, each with its id, its name and the text under its
// `### E<n>: <name>` heading.
export function examplesFrom(body) {
  const section = examplesOf(body);
  const heads = [...section.matchAll(EXAMPLE)];
  const examples = heads.map((head, index) => ({
    id: head[1],
    name: head[2],
    text: section.slice(head.index, heads[index + 1]?.index ?? section.length).trim(),
  }));
  const ids = new Set(examples.map(({ id }) => id));
  if (ids.size !== examples.length) {
    throw new Error("the spec names an example twice");
  }
  return examples;
}
