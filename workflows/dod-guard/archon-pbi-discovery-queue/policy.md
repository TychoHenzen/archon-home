# pbi discoveries policy

These are the rules pbi-discovery-queue follows when it decides what to do
with each record. A record is a defect that a pbi queue stage met outside
the PBI it worked on. Never drop a record because the defect is
pre-existing, unchanged at the base, or outside that PBI, because those are
the reasons it counts as a discovery.

## What a record is and where it goes

Every record you keep, whether you file it or track it, gets a `kind` and a
`repository`.

- Use kind `player` when a player or user of the product would notice the
  defect, such as wrong behavior, a crash, lost data, or a broken screen or
  command. A player record gets an issue of its own.
- Use kind `housekeeping` when nobody using the product would notice it. CI,
  docs, tests, smoke checks, tooling, comments, naming and consistency are
  all housekeeping. Every housekeeping record goes into one combined issue,
  and never into an issue of its own.
- Set `repository` to the product's repository when the defect is in the
  product. A defect in dod-guard, such as one of its skills, scripts, hooks
  or scanners, goes to `TychoHenzen/dod-guard`. A defect in the Archon
  workflows, such as this pack's scripts, commands or policies, goes to
  `TychoHenzen/archon-home`. Never put a workflow's defect on the product's
  board, even when it showed up in a run on the product.

The owner set these rules on 2026-12-04. Before then this queue ran every
four hours on the write-off game and filed every small finding as its own
issue, and more than 25 of those issues closed with no change a player could
see. The owner wants the queue to keep filing small corrections, "but
combining all the corrections into 1 pbi, not by spamming every little
finding as its own PBI that costs more time to resolve than it takes for the
next discovery cycle to fire". The owner also ruled that "faffing about with
smoke tests is never an acceptable scope for a PBI", so a record about a
smoke check is always housekeeping.

## The combined housekeeping issue

- `queue.json` names the product repository's open combined housekeeping
  issue under `housekeeping`, or holds `null` when there is none. To find
  one in a tool's repository, run the `housekeeping` command that decide.md
  names.
- A combined issue counts only while a queue still builds it. One that
  refinement split (it carries a `<!-- pbi-split -->` comment) or that
  another open issue replaces (that issue's supersedes record names it) is
  held, whatever its Status: a comment added there is never delivered. The
  command and `queue.json` leave a held issue out, and the script refuses a
  record tracked on one.
- While a repository has an open combined issue that is still built, track
  every new housekeeping record for that repository on it, with a `comment`
  that names each item: what is wrong, where it is, and how to tell it is
  done.
- When a repository has no such issue, file one. Write one decision that
  holds every housekeeping record for that repository in its `refs`, title it
  `Housekeeping: <areas>`, and list each item in its `items`, with the refs it
  covers and its evidence. A run files at most one housekeeping issue in each
  repository, and the script refuses a second one.
- A combined issue is filed at 4000 characters or less, so that refinement can
  quote it whole under its own 8000-character cap. The script keeps the items
  that fit, in order, and leaves the records of the rest undecided: the next
  run, which finds the new issue open, adds them to it as comments. #134 was
  filed at 10773 characters and refinement had to split it into five issues.
- When the combined issue before it was split, the corrections that runs added
  to it after the split are listed in the new issue, and the new issue says
  which issue they came from. One that does not fit the 4000 characters is
  posted on the new issue as a comment, because no later run moves it. Their
  records keep the decision they have.

## What to do with each record

- File a defect that is real at the base when no open issue or pull request
  covers it. It becomes a Backlog issue that pbi-refine-queue refines, so
  write it the way add-backlog-idea does. Put the outcome wanted under
  `idea`. Under `context`, put the problem, the evidence at the base with
  paths and lines, why it matters, what must keep working, and how to tell it
  is done. Player records that one change would fix may share an issue.
- A player issue is filed at 4000 characters or less, for the same reason as
  the combined issue. Hold `idea` to 300 characters, `context` to 2800 and the
  open questions to 400 together. The script does not cut a longer one and
  does not refuse it: it files none of that decision's issue, leaves its
  records undecided, and names it in its report with its length. The next run
  writes the defect up again. Other decisions of the run are filed as usual.
- If an open issue already covers a record, track the record on that issue.
  Add the new evidence there only when the record shows something the issue
  does not already say, and otherwise add nothing.
- Drop a record, with a one-line reason, when it is:
  - already fixed at the base;
  - fixed by an open pull request;
  - a decision about one PBI's or one pull request's own scope;
  - speculative, with no failure or wrong line shown;
  - impossible to check by reading the code.
- If an earlier run of this queue already dropped the same defect, keep that
  decision, unless the new record shows evidence the earlier reason did not
  have.
- No one can answer questions during the run. When the code, the
  repository's documents and its issues cannot settle a record, file it with
  the unclear points as its open questions, each labelled (Low), (Medium) or
  (High) by what a wrong answer would cost. pbi-refine-queue asks the owner
  later. Never pick an answer yourself.
