// GitHub as a pick or a route reads it through the closure commands
// (closure-run.mjs), with a Project snapshot that fails the way dod-guard's
// closure.mjs does: it exits 1 and writes one line to stderr. Every other
// command answers as slow-github.mjs's `github` does.

import { github } from "./slow-github.mjs";

// How closure.mjs's one line starts for a failed read of the Project.
export const READ = "closure snapshot failed: closure snapshot read failed: graphql repository.projectsV2: ";

// closure.mjs's line for a Project whose item list does not match the count
// the Project reports (dod-guard's snapshot-item-count.mjs).
export const incomplete = (read, reports) =>
  `${READ}item list is incomplete: read ${read}, Project reports ${reports}`;

// What a tick says of a Project that changed while it was read, as a pattern.
export const saysChanged = (read, reports) =>
  new RegExp(
    "^The Project changed while it was read " +
      `\\(the read found ${read} items and the Project reports ${reports}\\), ` +
      ".*the next tick reads the Project again$",
    "u",
  );

// What execFileSync throws for a closure command that exited 1 after it wrote
// `line` to stderr.
const failed = (line) =>
  Object.assign(new Error(`Command failed: node closure.mjs snapshot\n${line}\n`), {
    status: 1,
    stderr: `${line}\n`,
  });

// `github`'s `{ ran, reads }` whose snapshot command fails with `line`.
export function failingSnapshot(line, options = {}) {
  const fake = github(options);
  const run = (file, call, runOptions) => {
    if (call[1] !== "snapshot") {
      return fake.reads.run(file, call, runOptions);
    }
    fake.ran.push("snapshot");
    throw failed(line);
  };
  return { ran: fake.ran, reads: { ...fake.reads, run } };
}

// A Project that changed while it was read: the snapshot read `read` items and
// the Project reports `reports`.
export const changing = (read, reports, options) => failingSnapshot(incomplete(read, reports), options);
