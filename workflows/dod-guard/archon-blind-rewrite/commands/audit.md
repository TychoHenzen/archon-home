Audit a blind rewrite of `$INPUTS.target` for what it lost.

Follow the rubric below. Its one question is what the old version could do
or say that the new one cannot.

$reveal.output
Difference is the goal; only loss is a finding.

- Use `read_text` with scope `contract` for the contract.
- Read scope `approvals` if it exists. A cut it
  approves is not a gap. When it does not exist, no cut is approved.
- Use scopes `original` and `rewrite` for the two versions.
- If a scope is a directory, use `list_files` and then read or search individual
  paths relative to that scope. If it is one file, omit the path.

Change nothing.

Return:

- `verdict`: `clean` when the report finds no gap, otherwise `gaps`.
- `report`: the auditor report. Describe each gap by its behavior or claim and
  its trigger. Quote the old version only where the contract's Verbatim section
  requires the exact text; the repair session must not receive the original's
  wording.
