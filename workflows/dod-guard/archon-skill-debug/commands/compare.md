Compare two past runs of the Archon stage `$INPUTS.stage` and find where
their behavior diverged. One run went through cleanly and the other had to be
redone. Nothing is rerun: the two runs as they happened are the whole
evidence, so a difference you cannot tie to a step in them is not a finding.

Use the debug-files tools. Read the pair and traces by artifact filename.
Read large traces in line windows. Save `contrast.json` with `write_text`.

Scripts already picked and pulled the pair:

- `$ARTIFACTS_DIR/pair.json` lists both runs. Run 1 is the clean run: it
  declared advanced and the stage never ran again on its issue. Run 2 is the
  rework run: the stage ran again on the same issue afterwards, at
  `ranAgainAt`. For each run it gives the issue and repository, the workflow
  run, the model and effort, cost, tokens and turns as archon.db recorded
  them, the outcome and output the stage declared (`declared`), the commit of
  the workflow definitions the run used (`definitions`, which is the brief's
  version) and the commit its checkout started from (`checkout`).
- Run `k` is the file `trace-<k>.txt` next to it, every step numbered. Each
  trace is the whole session and is never truncated. Do not run any script
  and do not read transcripts yourself.

Read both traces in full. Then write one row for each component that
differed between the two runs. A component is one thing a run depends on:
the stage's brief, the model or effort, the issue's text, the checkout it
started from, a skill, script or tool result it used, or the input an earlier
stage handed it. A row says:

- `component`: which one. One row per component.
- `changed`: what changed between the two runs.
- `observed`: what difference in behavior was observed.
- `where`: where it shows, as `run <k> steps <a>-<b>` for each run that shows
  it, with the numbers from the traces. A script rejects a row that cites a
  step that does not exist.
- `verdict`: exactly one of `helped` (it helped the clean run through),
  `hurt` (it led to the rework), `no observed effect`, or `confounded` (it may
  explain the divergence, but another component changed too and one pair of
  runs cannot tell the two causes apart).

Then write at most one lesson, the one that should carry over to later runs
of this stage, or none. A lesson has a `cue` (the kind of situation it
applies to), the `change` to make, the `component` that change concerns, its
`evidence` (the ids of the rows behind it) and a `confidence` of `low`,
`medium` or `high`. A lesson whose rows are all confounded is not written.

Change nothing in the checkout and ask no one anything. The one file you write
is `$ARTIFACTS_DIR/contrast.json`. Replace any secret you quote with
`[redacted]`.

```json
{
  "rows": [
    {
      "id": "r1",
      "component": "the stage's brief",
      "changed": "Run 2 used definitions 1a2b3c, whose brief drops the readback step.",
      "observed": "Run 1 read the issue back before declaring; run 2 declared from memory.",
      "where": "run 1 steps 40-44, run 2 steps 31-33",
      "verdict": "hurt"
    }
  ],
  "lessons": [
    {
      "cue": "A stage that writes to GitHub and then declares its result.",
      "change": "Keep the readback step: read the written text back before declaring.",
      "component": "the stage's brief",
      "evidence": ["r1"],
      "confidence": "medium"
    }
  ]
}
```

A script checks the file and writes the report. It rejects the whole
comparison for a row whose verdict is not one of the four, for a second row
on one component, for more than one lesson, or for a lesson missing any of
its parts, and names each problem.
