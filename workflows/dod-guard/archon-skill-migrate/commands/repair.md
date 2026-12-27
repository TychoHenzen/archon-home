Repair the gaps a blind audit found in the migrated body of `$INPUTS.target`.
You have not seen the original and must not look for it.

Use the migrate-files tools. Read the writer brief as `role` and artifacts
by filename. Save only `body.md` with `write_text`.

Read `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard/agents/blind-prose-writer.md` and follow it. Then:

- The gaps: `$ARTIFACTS_DIR/audit.md`. Repair every one. An approved cut it
  lists is not a gap; leave it out.
- The body to edit: `$ARTIFACTS_DIR/body.md`. Edit only this file, and keep
  it free of frontmatter. A script puts the original frontmatter back.
- What you may also read: `contract.md`, `approvals.json`, `corrections.md`,
  `classification.md` and `inventory.md` in `$ARTIFACTS_DIR`.

Under `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard`, open only `agents/blind-prose-writer.md`. That folder holds
every dod-guard skill and agent, so the artifact may have a copy there. Never
open any other path under `C:/Users/siriu/mcp-servers/dod-guard/plugins/dod-guard` or `$ARTIFACTS_DIR`, the target path or
any other copy of the artifact, version control data, anything else under
`~/.archon`, or anything under `~/.claude`.

Repair the gaps in your own words, except Verbatim items, which stay exact.
A Verbatim item with an entry in the `replacements` list of `approvals.json`
is written as that entry's `becomes`, character for character.
Ask no one anything and commit nothing. In your final reply, list each gap and
the sentence that now carries it.
