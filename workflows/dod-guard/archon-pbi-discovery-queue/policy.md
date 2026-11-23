# pbi discoveries policy

The rules pbi-discovery-queue decides every record by. A record is a defect
a pbi queue stage met outside the PBI it worked on. "Pre-existing",
"unchanged at base" and "outside that PBI" are never reasons to drop one:
they are why it is a discovery.

- **File** a defect that is real at the base and covered by no open issue or
  pull request. It becomes a Backlog issue that pbi-refine-queue refines, so
  write it the way add-backlog-idea does: the outcome wanted under `idea`,
  and under `context` the problem, the evidence at the base with paths and
  lines, why it matters, what must keep working, and how to tell it is done.
  Records one change would fix may share an issue. Small consistency
  findings in one area, such as a stale comment, a small duplication or
  naming drift, share one issue titled `Cleanup: <area>` that names every
  item with its evidence. A defect a user or an operator would notice never
  joins a batch: it gets its own issue.
- **Track** a record an open issue already covers. Add the new evidence to
  that issue only when the record shows something the issue does not
  already say; otherwise add nothing.
- **Drop**, with a one-line reason, a record that is:
  - already fixed at the base;
  - fixed by an open pull request;
  - a decision about one PBI's or one pull request's own scope;
  - speculative, with no failure or wrong line shown;
  - impossible to check by reading the code.
- **A drop stays dropped.** A record an earlier pass decided keeps that
  decision unless the new record shows evidence the earlier reason did not
  have.
- **Nobody answers during the run.** A record the code, the repository's
  documents and its issues cannot settle is filed, with what is unclear as
  its open questions, each labelled (Low), (Medium) or (High) by what a
  wrong answer costs. pbi-refine-queue asks the owner. Never pick an answer
  yourself.
